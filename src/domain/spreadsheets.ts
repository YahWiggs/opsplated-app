import ExcelJS from "exceljs";
import Papa from "papaparse";

/**
 * Turn CSV or XLSX bytes into header + rows, finding the header row even when
 * vendors print a title block above the table. Cells are returned as plain
 * strings; nothing is evaluated (formulas use their cached result only).
 */

export interface Table {
  headers: string[];
  rows: Record<string, string>[];
  /** 1-based row number of the first data row in the source. */
  firstRowNumber: number;
  /** "Label: value" pairs found above the header row. */
  preamble: { label: string; value: string; row: number; column: string }[];
}

const MAX_ROWS = 20_000;

export function scoreHeaderRow(cells: string[], knownHeaders: string[]): number {
  const known = new Set(knownHeaders.map((h) => h.trim().toLowerCase()));
  return cells.filter((c) => known.has(c.trim().toLowerCase())).length;
}

function buildTable(grid: string[][], knownHeaders: string[]): Table {
  let headerIdx = 0;
  let best = -1;
  for (let i = 0; i < Math.min(grid.length, 40); i++) {
    const score = scoreHeaderRow(grid[i], knownHeaders);
    if (score > best) {
      best = score;
      headerIdx = i;
    }
  }
  const rawHeaders = grid[headerIdx] ?? [];
  // Disambiguate blank or repeated headers.
  const seen = new Map<string, number>();
  const headers = rawHeaders.map((h, i) => {
    const base = h.trim() || `Column ${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });

  const preamble: Table["preamble"] = [];
  for (let r = 0; r < headerIdx; r++) {
    const row = grid[r];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c].trim();
      if (!cell) continue;
      const m = cell.match(/^([^:]{2,40}):\s*(.+)$/);
      if (m) preamble.push({ label: m[1].trim(), value: m[2].trim(), row: r + 1, column: colName(c) });
      else if (/[a-z]/i.test(cell) && row[c + 1]?.trim() && cell.length <= 40) {
        preamble.push({ label: cell.replace(/[:#]\s*$/, "").trim(), value: row[c + 1].trim(), row: r + 1, column: colName(c + 1) });
      }
    }
  }

  const rows = grid.slice(headerIdx + 1, headerIdx + 1 + MAX_ROWS).map((cells) => {
    const o: Record<string, string> = {};
    headers.forEach((h, i) => (o[h] = (cells[i] ?? "").trim()));
    return o;
  });
  return { headers, rows, firstRowNumber: headerIdx + 2, preamble };
}

export function colName(i: number) {
  let s = "";
  i += 1;
  while (i > 0) {
    const m = (i - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
}

export function parseCsvTable(bytes: Uint8Array, knownHeaders: string[]): Table {
  let text = new TextDecoder("utf-8").decode(bytes);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const parsed = Papa.parse<string[]>(text, { skipEmptyLines: false });
  return buildTable(parsed.data.map((r) => r.map((c) => String(c ?? ""))), knownHeaders);
}

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    if ("result" in v && v.result !== undefined) return cellText(v.result as ExcelJS.CellValue);
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("text" in v && typeof v.text === "string") return v.text;
    if ("error" in v) return "";
    return "";
  }
  return String(v);
}

export async function parseXlsxTable(bytes: Uint8Array, knownHeaders: string[]): Promise<Table> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  const ws = wb.worksheets.find((w) => w.state === "visible") ?? wb.worksheets[0];
  if (!ws) return { headers: [], rows: [], firstRowNumber: 2, preamble: [] };
  const grid: string[][] = [];
  const last = Math.min(ws.rowCount, MAX_ROWS + 40);
  for (let r = 1; r <= last; r++) {
    const row = ws.getRow(r);
    const cells: string[] = [];
    for (let c = 1; c <= Math.min(ws.columnCount, 60); c++) cells.push(cellText(row.getCell(c).value));
    grid.push(cells);
  }
  // Drop fully blank rows but keep source row numbers stable by trimming only trailing blanks.
  while (grid.length && grid[grid.length - 1].every((c) => !c.trim())) grid.pop();
  return buildTable(grid, knownHeaders);
}
