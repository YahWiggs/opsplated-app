import { and, asc, desc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db, DbOrTx } from "@/db/client";
import { documents, salesPeriods, salesReports } from "@/db/schema";
import { checkUpload, safeFileName } from "@/domain/files";
import { documentHash } from "@/domain/invoices/duplicates";
import { normalizeDate } from "@/domain/invoices/tabularExtractor";
import { D } from "@/domain/money";
import {
  addDays,
  findOverlaps,
  granularityOf,
  NormalizedSales,
  normalizeSummaryRow,
  OverlapConflict,
  reconcileWeekAgainstDays,
} from "@/domain/sales/sales";
import { isQuSummaryReport, parseQuSummaryReports } from "@/domain/sales/quSummary";
import { parseCsvTable, parseXlsxTable } from "@/domain/spreadsheets";
import { audit, can, LocationContext, requireAnyPermission, requirePermission } from "../access";
import { AppError } from "../errors";
import type { Storage } from "../storage";

/**
 * Sales summary imports: the OpsPlated CSV template, and the QU POS
 * "Summary Report" CSV (one multi-day period, see domain/sales/quSummary).
 */

export const SALES_TEMPLATE_COLUMNS = [
  "start_date",
  "end_date",
  "net_food_sales",
  "net_beverage_sales",
  "net_other_sales",
  "net_sales",
  "discounts",
  "refunds",
  "tax",
  "tips",
  "gift_cards_sold",
  "check_count",
] as const;

export const SALES_TEMPLATE_CSV =
  SALES_TEMPLATE_COLUMNS.join(",") +
  "\n2026-12-07,2026-12-07,3200.00,450.00,0.00,,85.00,40.00,301.50,410.00,100.00,312\n";

const ALIASES: Record<string, (typeof SALES_TEMPLATE_COLUMNS)[number]> = {
  date: "start_date",
  business_date: "start_date",
  "business date": "start_date",
  "start date": "start_date",
  "end date": "end_date",
  "week ending": "end_date",
  "net food sales": "net_food_sales",
  food: "net_food_sales",
  "net beverage sales": "net_beverage_sales",
  beverage: "net_beverage_sales",
  "net other sales": "net_other_sales",
  "net sales": "net_sales",
  "gift cards sold": "gift_cards_sold",
  "gift card sales": "gift_cards_sold",
  // Average check needs the number of checks (orders) in the period.
  checks: "check_count",
  "check count": "check_count",
  "# of checks": "check_count",
  "number of checks": "check_count",
  orders: "check_count",
  "order count": "check_count",
  "# of orders": "check_count",
  "number of orders": "check_count",
  transactions: "check_count",
  "transaction count": "check_count",
  "# of transactions": "check_count",
  tickets: "check_count",
  "ticket count": "check_count",
};

function columnFor(header: string) {
  const h = header.trim().toLowerCase();
  if ((SALES_TEMPLATE_COLUMNS as readonly string[]).includes(h)) return h as (typeof SALES_TEMPLATE_COLUMNS)[number];
  return ALIASES[h] ?? null;
}

export interface ParsedSalesRow {
  sourceRow: number;
  normalized: NormalizedSales | null;
  errors: string[];
  raw: Record<string, string>;
}

export function parseSalesTable(headers: string[], rows: Record<string, string>[], firstRowNumber: number, opts: { refundsIncludedInNet: boolean }): ParsedSalesRow[] {
  const map = new Map<string, (typeof SALES_TEMPLATE_COLUMNS)[number]>();
  for (const h of headers) {
    const c = columnFor(h);
    if (c && ![...map.values()].includes(c)) map.set(h, c);
  }
  const out: ParsedSalesRow[] = [];
  rows.forEach((row, i) => {
    const v: Partial<Record<(typeof SALES_TEMPLATE_COLUMNS)[number], string>> = {};
    for (const [h, c] of map) v[c] = (row[h] ?? "").trim();
    if (Object.values(v).every((x) => !x)) return;
    const errors: string[] = [];
    const start = v.start_date ? normalizeDate(v.start_date) : null;
    const end = v.end_date ? normalizeDate(v.end_date) : start;
    if (!start) errors.push("Missing or invalid start date.");
    if (v.end_date && !end) errors.push("Invalid end date.");
    let normalized: NormalizedSales | null = null;
    if (!errors.length) {
      try {
        granularityOf(start!, end!);
        normalized = normalizeSummaryRow({
          startDate: start!,
          endDate: end!,
          netFood: v.net_food_sales || null,
          netBeverage: v.net_beverage_sales || null,
          netOther: v.net_other_sales || null,
          netTotal: v.net_sales || null,
          discounts: v.discounts || null,
          refunds: v.refunds || null,
          tax: v.tax || null,
          tips: v.tips || null,
          giftCardSold: v.gift_cards_sold || null,
          checkCount: v.check_count || null,
          refundsIncludedInNet: opts.refundsIncludedInNet,
          giftCardsIncludedInNet: false,
        });
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    }
    out.push({ sourceRow: firstRowNumber + i, normalized, errors, raw: row });
  });
  return out;
}

async function activePeriods(db: DbOrTx, locationId: string, from: string, to: string) {
  return db
    .select({ id: salesPeriods.id, reportId: salesPeriods.reportId, startDate: salesPeriods.startDate, endDate: salesPeriods.endDate, granularity: salesPeriods.granularity, netSales: salesPeriods.netSales })
    .from(salesPeriods)
    .where(and(eq(salesPeriods.locationId, locationId), eq(salesPeriods.active, true), lte(salesPeriods.startDate, to), gte(salesPeriods.endDate, from)));
}

async function createReport(
  db: Db,
  ctx: LocationContext,
  source: "csv" | "manual",
  periods: NormalizedSales[],
  extra: { documentId?: string; warnings: string[]; raw?: unknown[] },
) {
  if (!periods.length) throw new AppError("bad_request", "No sales rows were found.");
  const inner = findOverlaps(periods, []);
  if (inner.length) {
    throw new AppError("overlap", "The file has overlapping or repeated dates. Each day or week may appear once.", {
      conflicts: inner.map((c) => `${c.incoming.startDate}–${c.incoming.endDate}`),
    });
  }
  const start = periods.reduce((m, p) => (p.startDate < m ? p.startDate : m), periods[0].startDate);
  const end = periods.reduce((m, p) => (p.endDate > m ? p.endDate : m), periods[0].endDate);
  return db.transaction(async (tx) => {
    const [report] = await tx
      .insert(salesReports)
      .values({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        documentId: extra.documentId ?? null,
        source,
        startDate: start,
        endDate: end,
        warnings: extra.warnings,
        createdBy: ctx.userId,
      })
      .returning();
    await tx.insert(salesPeriods).values(
      periods.map((p, i) => ({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        reportId: report.id,
        startDate: p.startDate,
        endDate: p.endDate,
        granularity: p.granularity,
        netFoodSales: p.netFoodSales?.toString() ?? null,
        netBeverageSales: p.netBeverageSales?.toString() ?? null,
        netOtherSales: p.netOtherSales?.toString() ?? null,
        netSales: p.netSales?.toString() ?? null,
        discounts: p.discounts.toString(),
        refunds: p.refunds.toString(),
        tax: p.tax.toString(),
        tips: p.tips.toString(),
        giftCardSold: p.giftCardSold.toString(),
        checkCount: p.checkCount,
        active: false,
        raw: extra.raw?.[i] ?? null,
      })),
    );
    await audit(tx, ctx, "sales.imported", "sales_report", report.id, { source, start, end, periods: periods.length });
    return report;
  });
}

export async function importSalesFile(
  db: Db,
  storage: Storage,
  ctx: LocationContext,
  file: { bytes: Uint8Array; name: string },
  opts: { refundsIncludedInNet: boolean },
) {
  requirePermission(ctx, "sales:import");
  const check = checkUpload(file.bytes, file.name, ["csv", "xlsx"]);
  if (!check.ok) throw new AppError("unsupported_file", check.reason);
  const sha256 = documentHash(file.bytes);
  const [dupe] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.locationId, ctx.locationId), eq(documents.kind, "sales"), eq(documents.sha256, sha256)));
  if (dupe) throw new AppError("duplicate", "This exact sales file was already uploaded.");

  let parsed: ParsedSalesRow[];
  if (check.type === "csv" && isQuSummaryReport(file.bytes)) {
    // QU Summary Report: one multi-day period, never split into days.
    // QU Summary By Date Report: one daily period per day column.
    try {
      const results = parseQuSummaryReports(file.bytes);
      parsed = results.map((qu, i) => {
        const raw: Record<string, string> = { format: results.length > 1 ? "QU Summary By Date Report" : "QU Summary Report" };
        for (const g of qu.groups) raw[`item group: ${g.name}`] = `${g.amount} (${g.bucket})`;
        return { sourceRow: i + 1, normalized: qu.normalized, errors: [], raw };
      });
    } catch (e) {
      throw new AppError("bad_request", `This QU Summary Report could not be read: ${e instanceof Error ? e.message : String(e)}`);
    }
  } else {
    const known = [...SALES_TEMPLATE_COLUMNS, ...Object.keys(ALIASES)];
    const table = check.type === "csv" ? parseCsvTable(file.bytes, known) : await parseXlsxTable(file.bytes, known);
    parsed = parseSalesTable(table.headers, table.rows, table.firstRowNumber, opts);
  }
  const bad = parsed.filter((p) => p.errors.length);
  if (bad.length) {
    throw new AppError("bad_request", "Some rows could not be read. Fix them and upload again.", {
      rows: bad.slice(0, 20).map((b) => ({ row: b.sourceRow, errors: b.errors })),
    });
  }
  const storageKey = `org/${ctx.organizationId}/loc/${ctx.locationId}/sales/${randomUUID()}.${check.type}`;
  await storage.put(storageKey, file.bytes, check.mime);
  const [doc] = await db
    .insert(documents)
    .values({
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      kind: "sales",
      storageKey,
      sha256,
      mime: check.mime,
      sizeBytes: file.bytes.length,
      originalName: safeFileName(file.name),
      uploadedBy: ctx.userId,
    })
    .returning();
  const periods = parsed.map((p) => p.normalized!);
  const warnings = parsed.flatMap((p) => p.normalized!.warnings.map((w) => `Row ${p.sourceRow}: ${w}`));
  return createReport(db, ctx, "csv", periods, { documentId: doc.id, warnings, raw: parsed.map((p) => ({ row: p.sourceRow, values: p.raw })) });
}

export interface ManualSalesInput {
  startDate: string;
  endDate: string;
  netFood: string | null;
  netBeverage: string | null;
  netOther: string | null;
  discounts: string | null;
  refunds: string | null;
  tax: string | null;
  tips: string | null;
  giftCardSold: string | null;
  checkCount?: string | null;
}

export async function enterSalesManually(db: Db, ctx: LocationContext, input: ManualSalesInput) {
  requirePermission(ctx, "sales:import");
  const start = normalizeDate(input.startDate);
  const end = normalizeDate(input.endDate || input.startDate);
  if (!start || !end) throw new AppError("bad_request", "Enter a valid date.");
  let n: NormalizedSales;
  try {
    n = normalizeSummaryRow({
      startDate: start,
      endDate: end,
      netFood: input.netFood,
      netBeverage: input.netBeverage,
      netOther: input.netOther,
      discounts: input.discounts,
      refunds: input.refunds,
      tax: input.tax,
      tips: input.tips,
      giftCardSold: input.giftCardSold,
      checkCount: input.checkCount ?? null,
      refundsIncludedInNet: true,
    });
  } catch (e) {
    throw new AppError("bad_request", e instanceof Error ? e.message : "Invalid sales entry.");
  }
  if (n.netSales === null) throw new AppError("bad_request", "Enter at least net food sales.");
  return createReport(db, ctx, "manual", [n], { warnings: n.warnings });
}

export async function listSalesReports(db: DbOrTx, ctx: LocationContext) {
  requireAnyPermission(ctx, "sales:import", "sales:approve", "reports:read");
  return db
    .select()
    .from(salesReports)
    .where(and(eq(salesReports.organizationId, ctx.organizationId), eq(salesReports.locationId, ctx.locationId)))
    .orderBy(desc(salesReports.startDate), desc(salesReports.createdAt))
    .limit(200);
}

export async function getSalesReport(db: DbOrTx, ctx: LocationContext, reportId: string) {
  requireAnyPermission(ctx, "sales:import", "sales:approve", "reports:read");
  if (!/^[0-9a-f-]{36}$/i.test(reportId)) throw new AppError("not_found", "Sales report not found.");
  const [report] = await db
    .select()
    .from(salesReports)
    .where(and(eq(salesReports.id, reportId), eq(salesReports.organizationId, ctx.organizationId), eq(salesReports.locationId, ctx.locationId)));
  if (!report) throw new AppError("not_found", "Sales report not found.");
  const periods = await db.select().from(salesPeriods).where(eq(salesPeriods.reportId, report.id)).orderBy(asc(salesPeriods.startDate));
  const existing = (await activePeriods(db, ctx.locationId, report.startDate, report.endDate)).filter((p) => p.reportId !== report.id);
  const conflicts = report.status === "needs_review" ? findOverlaps(periods, existing.map((e) => ({ id: e.id, startDate: e.startDate, endDate: e.endDate, granularity: e.granularity }))) : [];
  // Reconcile view: incoming week vs existing days (and vice versa). Nothing is added together.
  const comparisons = conflicts
    .filter((c) => c.kind === "weekly_covers_daily" || c.kind === "daily_inside_weekly")
    .map((c) => {
      if (c.kind === "weekly_covers_daily") {
        const week = periods.find((p) => p.startDate === c.incoming.startDate)!;
        const days = existing.filter((e) => e.granularity === "daily" && e.startDate >= week.startDate && e.endDate <= week.endDate);
        const r = reconcileWeekAgainstDays(week.netSales ?? "0", days.map((d) => d.netSales ?? "0"));
        return { week: `${week.startDate}–${week.endDate}`, weekNetSales: week.netSales, daysSum: r.daysSum.toFixed(2), daysPresent: r.daysPresent, difference: r.difference.toFixed(2), matches: r.matches };
      }
      const week = existing.find((e) => e.id === c.existing.id)!;
      const days = periods.filter((p) => p.startDate >= week.startDate && p.endDate <= week.endDate);
      const r = reconcileWeekAgainstDays(week.netSales ?? "0", days.map((d) => d.netSales ?? "0"));
      return { week: `${week.startDate}–${week.endDate}`, weekNetSales: week.netSales, daysSum: r.daysSum.toFixed(2), daysPresent: r.daysPresent, difference: r.difference.toFixed(2), matches: r.matches };
    });
  return { report, periods, conflicts, comparisons, uncoveredAfterReplace: uncoveredAfterReplace(periods, existing, conflicts) };
}

/**
 * Replacing deactivates each overlapping approved period as a whole (it is never split).
 * These are the date ranges of those periods that the incoming report does not cover,
 * so they would have no sales until another upload fills them.
 */
export function uncoveredAfterReplace(
  incoming: { startDate: string; endDate: string }[],
  existing: { id: string; startDate: string; endDate: string }[],
  conflicts: OverlapConflict[],
): { startDate: string; endDate: string }[] {
  const ids = new Set(conflicts.map((c) => c.existing.id));
  const days = new Set<string>();
  for (const e of existing.filter((x) => ids.has(x.id))) for (let d = e.startDate; d <= e.endDate; d = addDays(d, 1)) days.add(d);
  for (const p of incoming) for (let d = p.startDate; d <= p.endDate; d = addDays(d, 1)) days.delete(d);
  const sorted = [...days].sort();
  const out: { startDate: string; endDate: string }[] = [];
  for (const d of sorted) {
    const last = out[out.length - 1];
    if (last && addDays(last.endDate, 1) === d) last.endDate = d;
    else out.push({ startDate: d, endDate: d });
  }
  return out;
}

/**
 * Approve a sales report. Overlapping active periods block approval unless the
 * manager explicitly chooses to replace them; replaced reports are kept for
 * audit, never deleted, and never added to the new figures.
 */
export async function approveSalesReport(db: Db, ctx: LocationContext, reportId: string, opts: { expectedVersion: number; replaceOverlapping?: boolean }) {
  requirePermission(ctx, "sales:approve");
  return db.transaction(async (tx) => {
    const [report] = await tx
      .select()
      .from(salesReports)
      .where(and(eq(salesReports.id, reportId), eq(salesReports.organizationId, ctx.organizationId), eq(salesReports.locationId, ctx.locationId)))
      .for("update");
    if (!report) throw new AppError("not_found", "Sales report not found.");
    if (report.status === "approved") return report;
    if (report.status !== "needs_review") throw new AppError("invalid_state", `This report is ${report.status}.`);
    if (report.version !== opts.expectedVersion) throw new AppError("conflict", "This report changed. Reload and try again.");

    const periods = await tx.select().from(salesPeriods).where(eq(salesPeriods.reportId, report.id));
    const existing = (await activePeriods(tx, ctx.locationId, report.startDate, report.endDate)).filter((p) => p.reportId !== report.id);
    const conflicts: OverlapConflict[] = findOverlaps(periods, existing.map((e) => ({ id: e.id, startDate: e.startDate, endDate: e.endDate, granularity: e.granularity })));
    if (conflicts.length && !opts.replaceOverlapping) {
      throw new AppError("overlap", "These dates overlap sales that are already approved. Replace them, or reject this report.", {
        conflicts: conflicts.map((c) => ({ incoming: c.incoming, existing: { startDate: c.existing.startDate, endDate: c.existing.endDate }, kind: c.kind })),
      });
    }
    if (conflicts.length) {
      const ids = [...new Set(conflicts.map((c) => c.existing.id))];
      const replacedReports = [...new Set(existing.filter((e) => ids.includes(e.id)).map((e) => e.reportId))];
      await tx.update(salesPeriods).set({ active: false, updatedAt: new Date() }).where(inArray(salesPeriods.id, ids));
      // A report is fully replaced when none of its periods remain active.
      for (const rid of replacedReports) {
        const stillActive = await tx.select({ id: salesPeriods.id }).from(salesPeriods).where(and(eq(salesPeriods.reportId, rid), eq(salesPeriods.active, true)));
        if (!stillActive.length) {
          await tx.update(salesReports).set({ status: "replaced", replacedById: report.id, updatedAt: new Date() }).where(eq(salesReports.id, rid));
        }
      }
      await audit(tx, ctx, "sales.replaced", "sales_report", report.id, { replacedPeriods: ids.length, replacedReports });
    }
    await tx.update(salesPeriods).set({ active: true, updatedAt: new Date() }).where(eq(salesPeriods.reportId, report.id));
    const [approved] = await tx
      .update(salesReports)
      .set({ status: "approved", approvedBy: ctx.userId, approvedAt: new Date(), version: report.version + 1, updatedAt: new Date() })
      .where(eq(salesReports.id, report.id))
      .returning();
    await audit(tx, ctx, "sales.approved", "sales_report", report.id, { periods: periods.length });
    return approved;
  });
}

export async function rejectSalesReport(db: Db, ctx: LocationContext, reportId: string) {
  requirePermission(ctx, "sales:approve");
  const [r] = await db
    .update(salesReports)
    .set({ status: "rejected", updatedAt: new Date() })
    .where(and(eq(salesReports.id, reportId), eq(salesReports.locationId, ctx.locationId), eq(salesReports.organizationId, ctx.organizationId), eq(salesReports.status, "needs_review")))
    .returning();
  if (!r) throw new AppError("invalid_state", "Only reports waiting for review can be rejected.");
  await audit(db, ctx, "sales.rejected", "sales_report", r.id);
  return r;
}

/** Whether to offer deleting a sales or item sales upload (the server re-checks everything). */
export function canOfferSalesDelete(ctx: LocationContext, status: string, createdBy: string) {
  if (can(ctx, "sales:approve")) return true;
  return can(ctx, "sales:import") && createdBy === ctx.userId && status !== "approved" && status !== "replaced";
}

/**
 * Delete a sales report and its uploaded file, at any status, so a mistake can be
 * fixed by uploading the right file. Approved figures simply stop counting; sales
 * it replaced earlier are not brought back (delete those too and upload again).
 * Approved or replaced reports, and other people's uploads, take a sales approver.
 */
export async function deleteSalesReport(db: Db, storage: Storage, ctx: LocationContext, reportId: string) {
  requirePermission(ctx, "sales:import");
  if (!/^[0-9a-f-]{36}$/i.test(reportId)) throw new AppError("not_found", "Sales report not found.");
  const removed = await db.transaction(async (tx) => {
    const [report] = await tx
      .select()
      .from(salesReports)
      .where(and(eq(salesReports.id, reportId), eq(salesReports.organizationId, ctx.organizationId), eq(salesReports.locationId, ctx.locationId)))
      .for("update");
    if (!report) throw new AppError("not_found", "Sales report not found.");
    if (report.status === "approved" || report.status === "replaced" || report.createdBy !== ctx.userId) requirePermission(ctx, "sales:approve");
    const [doc] = report.documentId ? await tx.select().from(documents).where(eq(documents.id, report.documentId)) : [];
    await tx.update(salesReports).set({ replacedById: null }).where(eq(salesReports.replacedById, report.id));
    await tx.delete(salesReports).where(eq(salesReports.id, report.id)); // periods cascade
    if (doc) await tx.delete(documents).where(eq(documents.id, doc.id));
    await audit(tx, ctx, "sales.deleted", "sales_report", report.id, {
      status: report.status,
      startDate: report.startDate,
      endDate: report.endDate,
      fileName: doc?.originalName ?? null,
      sha256: doc?.sha256 ?? null,
    });
    return { storageKey: doc?.storageKey ?? null };
  });
  if (removed.storageKey) await storage.delete(removed.storageKey).catch((e) => console.error("[storage] delete failed", removed.storageKey, e));
}

/** QU sales periods already imported without a check count, whose original file is stored. */
async function periodsMissingChecks(db: DbOrTx, ctx: LocationContext) {
  return db
    .select({ id: salesPeriods.id, storageKey: documents.storageKey, startDate: salesPeriods.startDate, endDate: salesPeriods.endDate })
    .from(salesPeriods)
    .innerJoin(salesReports, eq(salesReports.id, salesPeriods.reportId))
    .innerJoin(documents, eq(documents.id, salesReports.documentId))
    .where(and(eq(salesPeriods.locationId, ctx.locationId), eq(salesPeriods.organizationId, ctx.organizationId), eq(salesPeriods.granularity, "period"), eq(salesPeriods.active, true), isNull(salesPeriods.checkCount), eq(documents.mime, "text/csv")));
}

export async function countPeriodsMissingChecks(db: DbOrTx, ctx: LocationContext) {
  requirePermission(ctx, "location:read");
  return (await periodsMissingChecks(db, ctx)).length;
}

/**
 * Re-read stored QU Summary Reports and fill in the check count on periods imported
 * before it was read. Only the check count changes; sales figures are left as approved.
 */
export async function backfillCheckCounts(db: Db, storage: Storage, ctx: LocationContext) {
  requirePermission(ctx, "sales:import");
  const rows = await periodsMissingChecks(db, ctx);
  let filled = 0;
  for (const r of rows) {
    const bytes = await storage.get(r.storageKey);
    if (!isQuSummaryReport(bytes)) continue;
    const n = parseQuSummaryReports(bytes).find((q) => q.normalized.startDate === r.startDate && q.normalized.endDate === r.endDate)?.normalized;
    if (!n || n.checkCount === null) continue;
    await db.update(salesPeriods).set({ checkCount: n.checkCount, updatedAt: new Date() }).where(and(eq(salesPeriods.id, r.id), isNull(salesPeriods.checkCount)));
    filled++;
  }
  if (filled) await audit(db, ctx, "sales.check_counts_filled", "location", ctx.locationId, { periods: filled });
  return { filled, skipped: rows.length - filled };
}

/** Sum approved daily rows inside a range, for drill-down and checks. */
export async function salesTotals(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  const rows = await activePeriods(db, ctx.locationId, from, to);
  return rows.reduce((s, r) => s.plus(r.netSales ?? 0), D(0));
}

export { addDays };
