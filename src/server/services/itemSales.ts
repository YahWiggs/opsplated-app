import { and, asc, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db, DbOrTx } from "@/db/client";
import { documents, itemSalesImports, itemSalesLines } from "@/db/schema";
import { checkUpload, safeFileName } from "@/domain/files";
import { documentHash } from "@/domain/invoices/duplicates";
import { normalizeDate } from "@/domain/invoices/tabularExtractor";
import { parseAmount } from "@/domain/money";
import { parseCsvTable, parseXlsxTable } from "@/domain/spreadsheets";
import { audit, LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import type { Storage } from "../storage";
import { autoLinkBottledDrinkNames } from "./bottledDrinks";
import { normalizeAlias, resolvePosNames } from "./recipes";

/**
 * Item-level sales (product mix). Used for theoretical usage only; dollar sales for
 * ratios still come from the sales summaries. Active imports may not overlap.
 */

export const ITEM_SALES_COLUMNS = ["business_date", "start_date", "end_date", "item", "quantity", "net_sales", "prepared_voids"] as const;
type Col = (typeof ITEM_SALES_COLUMNS)[number];

export const ITEM_SALES_TEMPLATE_CSV =
  "business_date,item,quantity,net_sales,prepared_voids\n2026-12-07,Ham Sandwich,42,377.58,1\n2026-12-07,Add Bacon,9,18.00,0\n";

const ALIASES: Record<string, Col> = {
  date: "business_date",
  "business date": "business_date",
  "start date": "start_date",
  "end date": "end_date",
  "menu item": "item",
  "item name": "item",
  name: "item",
  product: "item",
  qty: "quantity",
  "qty sold": "quantity",
  "quantity sold": "quantity",
  sold: "quantity",
  count: "quantity",
  "net sales": "net_sales",
  sales: "net_sales",
  amount: "net_sales",
  "prepared voids": "prepared_voids",
  "voids (prepared)": "prepared_voids",
  waste: "prepared_voids",
};

function columnFor(h: string): Col | null {
  const k = h.trim().toLowerCase();
  if ((ITEM_SALES_COLUMNS as readonly string[]).includes(k)) return k as Col;
  return ALIASES[k] ?? null;
}

export interface ItemRow {
  businessDate: string | null;
  rawName: string;
  quantity: string;
  preparedVoids: string;
  netSales: string | null;
}

/**
 * Report period printed above the table, e.g. Qu POS: "Date From: 08/17/2026 - Date To: 08/31/2026".
 * Takes the "Label: value" pairs the spreadsheet reader found above the header row.
 */
export function periodFromPreamble(preamble: { label: string; value: string }[]): { start: string; end: string } | null {
  for (const p of preamble) {
    const text = `${p.label}: ${p.value}`;
    const m = text.match(/(?:date\s*)?from:?\s*([\d/.-]+)\s*(?:-|–|to)\s*(?:date\s*)?(?:to:?\s*)?([\d/.-]+)/i);
    if (!m) continue;
    const start = normalizeDate(m[1]);
    const end = normalizeDate(m[2]);
    if (start && end) return { start, end };
  }
  return null;
}

export function parseItemSalesTable(
  headers: string[],
  rows: Record<string, string>[],
  firstRow: number,
  /** Period for the whole file when rows carry no dates (from the report heading). */
  period: { start: string; end: string } | null = null,
) {
  const map = new Map<string, Col>();
  for (const h of headers) {
    const c = columnFor(h);
    if (c && ![...map.values()].includes(c)) map.set(h, c);
  }
  const has = new Set(map.values());
  if (!has.has("item") || !has.has("quantity")) throw new AppError("bad_request", "The file needs at least an item column and a quantity column.");
  const out: ItemRow[] = [];
  const errors: string[] = [];
  let start: string | null = null;
  let end: string | null = null;
  rows.forEach((row, i) => {
    const n = firstRow + i;
    const v: Partial<Record<Col, string>> = {};
    for (const [h, c] of map) v[c] = (row[h] ?? "").trim();
    if (Object.values(v).every((x) => !x)) return;
    if (!v.item) return errors.push(`Row ${n}: item name is missing.`);
    if (/^(totals?|grand totals?|sub\s*totals?)$/i.test(v.item)) return; // group and report total rows
    const qty = parseAmount(v.quantity);
    if (!qty) return errors.push(`Row ${n}: quantity is not a number.`);
    const voids = v.prepared_voids ? parseAmount(v.prepared_voids) : null;
    if (v.prepared_voids && !voids) return errors.push(`Row ${n}: prepared voids is not a number.`);
    if (voids && voids.isNeg()) return errors.push(`Row ${n}: prepared voids cannot be negative.`);
    const net = v.net_sales ? parseAmount(v.net_sales) : null;
    let date: string | null = null;
    if (v.business_date) {
      date = normalizeDate(v.business_date);
      if (!date) return errors.push(`Row ${n}: date is not valid.`);
    }
    if (v.start_date) {
      const s = normalizeDate(v.start_date);
      if (!s) return errors.push(`Row ${n}: start date is not valid.`);
      start = start && start < s ? start : s;
    }
    if (v.end_date) {
      const e = normalizeDate(v.end_date);
      if (!e) return errors.push(`Row ${n}: end date is not valid.`);
      end = end && end > e ? end : e;
    }
    out.push({ businessDate: date, rawName: v.item, quantity: qty.toString(), preparedVoids: voids?.toString() ?? "0", netSales: net?.toString() ?? null });
  });
  if (errors.length) throw new AppError("bad_request", "Some rows could not be read. Fix them and upload again.", { errors: errors.slice(0, 30) });
  if (!out.length) throw new AppError("bad_request", "No item rows were found.");
  const dated = out.filter((r) => r.businessDate);
  if (dated.length && dated.length !== out.length) throw new AppError("bad_request", "Either every row has a date, or none do (with start and end dates for the whole period).");
  if (dated.length) {
    const ds = dated.map((r) => r.businessDate!).sort();
    start = ds[0];
    end = ds[ds.length - 1];
  }
  if ((!start || !end) && period) {
    start = period.start;
    end = period.end;
  }
  if (!start || !end) throw new AppError("bad_request", "Add a business_date to each row, or start_date and end_date for the period.");
  if (end < start) throw new AppError("bad_request", "End date is before start date.");
  return { rows: out, startDate: start as string, endDate: end as string };
}

export async function importItemSalesFile(db: Db, storage: Storage, ctx: LocationContext, file: { bytes: Uint8Array; name: string }) {
  requirePermission(ctx, "sales:import");
  const check = checkUpload(file.bytes, file.name, ["csv", "xlsx"]);
  if (!check.ok) throw new AppError("unsupported_file", check.reason);
  const sha256 = documentHash(file.bytes);
  const [dupe] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.locationId, ctx.locationId), eq(documents.kind, "sales"), eq(documents.sha256, sha256)));
  if (dupe) throw new AppError("duplicate", "This exact file was already uploaded.");
  const known = [...ITEM_SALES_COLUMNS, ...Object.keys(ALIASES)];
  const table = check.type === "csv" ? parseCsvTable(file.bytes, known) : await parseXlsxTable(file.bytes, known);
  const parsed = parseItemSalesTable(table.headers, table.rows, table.firstRowNumber, periodFromPreamble(table.preamble));
  const storageKey = `org/${ctx.organizationId}/loc/${ctx.locationId}/item-sales/${randomUUID()}.${check.type}`;
  await storage.put(storageKey, file.bytes, check.mime);
  return db.transaction(async (tx) => {
    const [doc] = await tx
      .insert(documents)
      .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, kind: "sales", storageKey, sha256, mime: check.mime, sizeBytes: file.bytes.length, originalName: safeFileName(file.name), uploadedBy: ctx.userId })
      .returning();
    return createImport(tx, ctx, parsed, doc.id);
  });
}

export async function createImport(tx: DbOrTx, ctx: LocationContext, parsed: { rows: ItemRow[]; startDate: string; endDate: string }, documentId: string | null) {
  requirePermission(ctx, "sales:import");
  const [imp] = await tx
    .insert(itemSalesImports)
    .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, documentId, startDate: parsed.startDate, endDate: parsed.endDate, createdBy: ctx.userId })
    .returning();
  const chunk = 500;
  for (let i = 0; i < parsed.rows.length; i += chunk) {
    await tx.insert(itemSalesLines).values(
      parsed.rows.slice(i, i + chunk).map((r, j) => ({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        importId: imp.id,
        lineNumber: i + j + 1,
        businessDate: r.businessDate,
        rawName: r.rawName,
        alias: normalizeAlias(r.rawName),
        quantity: r.quantity,
        preparedVoids: r.preparedVoids,
        netSales: r.netSales,
      })),
    );
  }
  const drinksLinked = await autoLinkBottledDrinkNames(tx, ctx, [...new Set(parsed.rows.map((r) => r.rawName))]);
  await audit(tx, ctx, "item_sales.imported", "item_sales_import", imp.id, { startDate: imp.startDate, endDate: imp.endDate, rows: parsed.rows.length, drinksLinked });
  return imp;
}

export async function listItemSalesImports(db: DbOrTx, ctx: LocationContext) {
  return db.select().from(itemSalesImports).where(eq(itemSalesImports.locationId, ctx.locationId)).orderBy(desc(itemSalesImports.startDate), desc(itemSalesImports.createdAt));
}

async function getImport(db: DbOrTx, ctx: LocationContext, id: string, lock = false) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("not_found", "Import not found.");
  const q = db.select().from(itemSalesImports).where(and(eq(itemSalesImports.id, id), eq(itemSalesImports.locationId, ctx.locationId), eq(itemSalesImports.organizationId, ctx.organizationId)));
  const [r] = lock ? await q.for("update") : await q;
  if (!r) throw new AppError("not_found", "Import not found.");
  return r;
}

/** An import with each POS name resolved, grouped by name. */
export async function getItemSalesImport(db: DbOrTx, ctx: LocationContext, id: string) {
  const imp = await getImport(db, ctx, id);
  const lines = await db.select().from(itemSalesLines).where(eq(itemSalesLines.importId, imp.id)).orderBy(asc(itemSalesLines.lineNumber));
  const names = await resolvePosNames(db, ctx);
  const groups = new Map<string, { alias: string; rawName: string; quantity: number; netSales: number | null; lines: number; target: ReturnType<typeof names.get> }>();
  for (const l of lines) {
    const g = groups.get(l.alias) ?? { alias: l.alias, rawName: l.rawName, quantity: 0, netSales: null, lines: 0, target: names.get(l.alias) };
    g.quantity += Number(l.quantity);
    if (l.netSales !== null) g.netSales = (g.netSales ?? 0) + Number(l.netSales); // display and sorting only
    g.lines++;
    groups.set(l.alias, g);
  }
  const overlaps = await db
    .select({ id: itemSalesImports.id, startDate: itemSalesImports.startDate, endDate: itemSalesImports.endDate })
    .from(itemSalesImports)
    .where(and(eq(itemSalesImports.locationId, ctx.locationId), eq(itemSalesImports.active, true), lte(itemSalesImports.startDate, imp.endDate), gte(itemSalesImports.endDate, imp.startDate)));
  return { import: imp, names: [...groups.values()].sort((a, b) => (b.netSales ?? 0) - (a.netSales ?? 0) || b.quantity - a.quantity), lineCount: lines.length, overlaps: overlaps.filter((o) => o.id !== imp.id) };
}

export async function approveItemSales(db: Db, ctx: LocationContext, id: string, opts: { expectedVersion: number; replaceOverlapping?: boolean }) {
  requirePermission(ctx, "sales:approve");
  try {
    return await db.transaction(async (tx) => {
      const imp = await getImport(tx, ctx, id, true);
      if (imp.status === "approved") return imp;
      if (imp.status !== "needs_review") throw new AppError("invalid_state", `This import is ${imp.status}.`);
      if (imp.version !== opts.expectedVersion) throw new AppError("conflict", "This import changed. Reload and try again.");
      const overlapping = await tx
        .select()
        .from(itemSalesImports)
        .where(and(eq(itemSalesImports.locationId, ctx.locationId), eq(itemSalesImports.active, true), lte(itemSalesImports.startDate, imp.endDate), gte(itemSalesImports.endDate, imp.startDate)))
        .for("update");
      if (overlapping.length) {
        if (!opts.replaceOverlapping)
          throw new AppError("overlap", "Item sales for some of these dates were already approved. Replace them, or reject this file.", {
            conflicts: overlapping.map((o) => `${o.startDate} to ${o.endDate}`),
          });
        await tx.update(itemSalesImports).set({ active: false, status: "replaced", updatedAt: new Date() }).where(inArray(itemSalesImports.id, overlapping.map((o) => o.id)));
      }
      const [row] = await tx
        .update(itemSalesImports)
        .set({ status: "approved", active: true, approvedBy: ctx.userId, approvedAt: new Date(), version: imp.version + 1, updatedAt: new Date() })
        .where(eq(itemSalesImports.id, imp.id))
        .returning();
      await audit(tx, ctx, "item_sales.approved", "item_sales_import", imp.id, { replaced: overlapping.map((o) => o.id) });
      return row;
    });
  } catch (e) {
    const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code;
    if (code === "23P01") throw new AppError("overlap", "Another import for these dates was approved at the same moment. Reload and try again.");
    throw e;
  }
}

/**
 * Delete an item sales import and its uploaded file, at any status, so a mistake can
 * be fixed by uploading the right file. Imports it replaced are not brought back.
 * Approved or replaced imports, and other people's uploads, take a sales approver.
 */
export async function deleteItemSales(db: Db, storage: Storage, ctx: LocationContext, id: string) {
  requirePermission(ctx, "sales:import");
  const removed = await db.transaction(async (tx) => {
    const imp = await getImport(tx, ctx, id, true);
    if (imp.status === "approved" || imp.status === "replaced" || imp.createdBy !== ctx.userId) requirePermission(ctx, "sales:approve");
    const [doc] = imp.documentId ? await tx.select().from(documents).where(eq(documents.id, imp.documentId)) : [];
    await tx.delete(itemSalesImports).where(eq(itemSalesImports.id, imp.id)); // lines cascade
    if (doc) await tx.delete(documents).where(eq(documents.id, doc.id));
    await audit(tx, ctx, "item_sales.deleted", "item_sales_import", imp.id, {
      status: imp.status,
      startDate: imp.startDate,
      endDate: imp.endDate,
      fileName: doc?.originalName ?? null,
      sha256: doc?.sha256 ?? null,
    });
    return { storageKey: doc?.storageKey ?? null };
  });
  if (removed.storageKey) await storage.delete(removed.storageKey).catch((e) => console.error("[storage] delete failed", removed.storageKey, e));
}

export async function rejectItemSales(db: Db, ctx: LocationContext, id: string) {
  requirePermission(ctx, "sales:approve");
  return db.transaction(async (tx) => {
    const imp = await getImport(tx, ctx, id, true);
    if (imp.status !== "needs_review") throw new AppError("invalid_state", "Only imports waiting for review can be rejected.");
    const [row] = await tx.update(itemSalesImports).set({ status: "rejected", version: imp.version + 1, updatedAt: new Date() }).where(eq(itemSalesImports.id, imp.id)).returning();
    await audit(tx, ctx, "item_sales.rejected", "item_sales_import", imp.id);
    return row;
  });
}
