import Papa from "papaparse";
import { normalizeDate } from "../invoices/tabularExtractor";
import { D, Decimal } from "../money";
import { normalizeSummaryRow, NormalizedSales } from "./sales";

/**
 * Reader for the QU POS "Summary Report" CSV export.
 *
 * The Summary Report covers one date range (QU limits it to 15 days) and has no daily
 * breakdown, so it becomes exactly one sales period. We never split it into days.
 * The Summary By Date Report has the same rows with one column per day, so each day
 * becomes its own daily sales period.
 *
 * Only the Sales, Refunded and Returned, Tips and Item Groups sections are read, plus a
 * check/order count line if the export has one (for average check).
 * Employee, labor and payment sections are ignored and never stored as fields.
 */

export interface QuSummaryResult {
  normalized: NormalizedSales;
  /** Item group name → amount, and which bucket it was counted in. */
  groups: { name: string; amount: string; bucket: "food" | "beverage" | "other" }[];
}

/**
 * Number of checks: QU prints it as Checks → "Total Checks Count". Other check/order count
 * lines are a fallback, except in sections that count only some checks (force closed, expired, voids).
 */
const SKIP_FOR_CHECKS = /employee|labor|force closed|expired|void|end of day|till|deposit/i;
const CHECK_COUNT_METRIC = /^(?:(?:number|#|no\.?|count|total) of )?(?:checks?|orders?|transactions?|tickets?)(?: count)?$/i;

/** "Summary Report" (one period) or "Summary By Date Report" (one column per day). */
export function isQuSummaryReport(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.slice(0, 200)).replace(/^\uFEFF/, "").trimStart();
  return /^"?Summary (?:By Date )?Report"?\s*(\r?\n|$)/i.test(head);
}

export function bucketForItemGroup(name: string): "food" | "beverage" | "other" {
  const n = name.toLowerCase();
  if (/no item group|gift card|non-revenue|donation/.test(n)) return "other";
  if (/drink|beverage|bev\b|fountain|coffee|tea\b|soda|juice/.test(n)) return "beverage";
  return "food";
}

export function parseQuSummaryReport(bytes: Uint8Array): QuSummaryResult {
  const all = parseQuSummaryReports(bytes);
  if (all.length !== 1) throw new Error("This report has one column per day. Read it with parseQuSummaryReports.");
  return all[0];
}

/**
 * Read a QU Summary Report (one result for the whole range) or a Summary By Date Report
 * (one result per day column, so tips and sales land on the day they happened). The
 * by-date "Total" column is ignored: the days already add up to it.
 */
export function parseQuSummaryReports(bytes: Uint8Array): QuSummaryResult[] {
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, "");
  const rows = Papa.parse<string[]>(text, { skipEmptyLines: true }).data;

  let start: string | null = null;
  let end: string | null = null;
  for (const r of rows.slice(0, 10)) {
    const m = /Date From:\s*([\d/.-]+)\s*-\s*Date To:\s*([\d/.-]+)/i.exec(r.join(","));
    if (m) {
      start = normalizeDate(m[1]);
      end = normalizeDate(m[2]);
      break;
    }
  }
  if (!start || !end) throw new Error("Could not find the report's Date From / Date To line.");

  const headerIdx = rows.findIndex((r) => r[0]?.trim().toLowerCase() === "section" && r[1]?.trim().toLowerCase() === "metric");
  if (headerIdx < 0) throw new Error("Could not find the Section, Metric, Value columns.");
  const header = rows[headerIdx];
  const dayColumns: { col: number; date: string }[] = [];
  for (let c = 2; c < header.length; c++) {
    const m = /(\d{1,2}\/\d{1,2}\/\d{2,4})\s*$/.exec(header[c] ?? "");
    const date = m ? normalizeDate(m[1]) : null;
    if (date) dayColumns.push({ col: c, date });
  }
  if (!dayColumns.length) return [readColumn(rows, headerIdx, 2, start, end)];
  if (new Set(dayColumns.map((d) => d.date)).size !== dayColumns.length) throw new Error("The same day appears in two columns.");
  for (const d of dayColumns) if (d.date < start || d.date > end) throw new Error(`The column for ${d.date} is outside the report's dates.`);
  return dayColumns.map((d) => readColumn(rows, headerIdx, d.col, d.date, d.date));
}

function readColumn(rows: string[][], headerIdx: number, col: number, start: string, end: string): QuSummaryResult {
  const values = new Map<string, Map<string, string>>();
  const groups: QuSummaryResult["groups"] = [];
  let section = "";
  let checkCount: string | null = null;
  let totalChecks: string | null = null;
  for (const r of rows.slice(headerIdx + 1)) {
    if (r.length <= col) continue;
    if (r[0]?.trim()) section = r[0].trim();
    // The by-date export adds " (Value)" to every metric name.
    const metric = (r[1] ?? "").trim().replace(/\s*\(value\)$/i, "");
    const value = (r[col] ?? "").trim();
    if (section === "Checks" && /^total checks? count$/i.test(metric)) totalChecks = value;
    else if (checkCount === null && !SKIP_FOR_CHECKS.test(section) && CHECK_COUNT_METRIC.test(metric)) checkCount = value;
    if (!["Sales", "Refunded and Returned", "Tips", "Item Groups"].includes(section)) continue;
    if (!metric) continue;
    if (section === "Item Groups") {
      if (metric.toLowerCase() === "total") continue;
      const name = metric.replace(/^sales\s+/i, "");
      groups.push({ name, amount: value, bucket: bucketForItemGroup(name) });
      continue;
    }
    if (!values.has(section)) values.set(section, new Map());
    const s = values.get(section)!;
    if (!s.has(metric)) s.set(metric, value);
  }

  const get = (section: string, metric: string) => values.get(section)?.get(metric) ?? null;
  const netTotal = get("Sales", "Net Sales");
  if (netTotal === null) throw new Error("The report has no Net Sales line.");

  let food: Decimal | null = null;
  let bev: Decimal | null = null;
  let other: Decimal | null = null;
  for (const g of groups) {
    const amt = D(g.amount || "0");
    if (g.bucket === "food") food = (food ?? D(0)).plus(amt);
    else if (g.bucket === "beverage") bev = (bev ?? D(0)).plus(amt);
    else other = (other ?? D(0)).plus(amt);
  }
  if (groups.length && bev === null) bev = D(0);
  if (groups.length && other === null) other = D(0);

  const normalized = normalizeSummaryRow({
    startDate: start,
    endDate: end,
    netFood: food?.toFixed(2) ?? null,
    netBeverage: bev?.toFixed(2) ?? null,
    netOther: other?.toFixed(2) ?? null,
    netTotal,
    discounts: get("Sales", "Discounts"),
    refunds: get("Refunded and Returned", "Returned Items"),
    tax: get("Sales", "Taxes"),
    tips: get("Tips", "Total"),
    giftCardSold: get("Sales", "Gift Card Sales"),
    checkCount: (totalChecks ?? checkCount)?.replace(/,/g, "") ?? null,
    // QU's Net Sales already has returned items taken out.
    refundsIncludedInNet: true,
    giftCardsIncludedInNet: false,
  });
  return { normalized, groups };
}
