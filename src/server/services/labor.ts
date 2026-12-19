import { and, asc, desc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db, DbOrTx } from "@/db/client";
import { documents, laborEntries, laborReports, locations, salesPeriods } from "@/db/schema";
import { checkUpload, safeFileName } from "@/domain/files";
import { documentHash } from "@/domain/invoices/duplicates";
import { normalizeDate } from "@/domain/invoices/tabularExtractor";
import { KNOWN_LABOR_HEADERS, laborTotals, parseLaborRows } from "@/domain/labor/laborImport";
import { D, percentOf, ZERO } from "@/domain/money";
import { daysBetweenInclusive, missingDates } from "@/domain/sales/sales";
import { parseCsvTable, parseXlsxTable } from "@/domain/spreadsheets";
import { audit, LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import type { Storage } from "../storage";
import { ensureStaff } from "./staff";

/**
 * Labor cost imports. A file becomes a labor report waiting for review; once
 * approved its pay counts toward labor cost for its dates. Overlapping approved
 * reports are never added together: the manager replaces them or rejects the new one.
 */

const MAX_LABOR_DAYS = 62;

export async function importLaborFile(
  db: Db,
  storage: Storage,
  ctx: LocationContext,
  file: { bytes: Uint8Array; name: string },
  period: { startDate?: string | null; endDate?: string | null } = {},
) {
  requirePermission(ctx, "labor:manage");
  const check = checkUpload(file.bytes, file.name, ["csv", "xlsx"]);
  if (!check.ok) throw new AppError("unsupported_file", check.reason);
  const pStart = period.startDate ? normalizeDate(period.startDate) : null;
  const pEnd = period.endDate ? normalizeDate(period.endDate) : pStart;
  if (period.startDate && !pStart) throw new AppError("bad_request", "The pay period start is not a valid date.");
  if (pStart && pEnd && pEnd < pStart) throw new AppError("bad_request", "The pay period ends before it starts.");

  const sha256 = documentHash(file.bytes);
  const [dupe] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.locationId, ctx.locationId), eq(documents.kind, "labor"), eq(documents.sha256, sha256)));
  if (dupe) throw new AppError("duplicate", "This exact labor file was already uploaded.");

  const table = check.type === "csv" ? parseCsvTable(file.bytes, KNOWN_LABOR_HEADERS) : await parseXlsxTable(file.bytes, KNOWN_LABOR_HEADERS);
  // Payroll summaries often print the period above the table ("Pay Period: 12/01/2026 - 12/15/2026").
  let start = pStart;
  let end = pEnd;
  if (!start) {
    for (const p of table.preamble) {
      // QU: "Date From: 08/17/2026 - Date To: 09/17/2026"
      const qu = `${p.label}: ${p.value}`.match(/date\s*from:?\s*(\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}).*?date\s*to:?\s*(\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4})/i);
      if (qu) {
        start = normalizeDate(qu[1]);
        end = normalizeDate(qu[2]);
        if (start && end) break;
      }
      const m = p.value.match(/(\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4})\s*(?:-|–|to|through|thru)\s*(\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4})/i);
      if (m && /period|dates?|range|week/i.test(p.label)) {
        start = normalizeDate(m[1]);
        end = normalizeDate(m[2]);
        if (start && end) break;
      }
    }
  }
  const parsed = parseLaborRows(table.headers, table.rows, table.firstRowNumber, { startDate: start, endDate: end });
  if (parsed.errors.length) {
    throw new AppError("bad_request", "Some rows could not be read. Fix them and upload again.", { rows: parsed.errors.slice(0, 20) });
  }
  if (!parsed.entries.length) throw new AppError("bad_request", "No labor rows were found in this file.");
  const reportStart = parsed.startDate!;
  const reportEnd = parsed.endDate!;
  if (daysBetweenInclusive(reportStart, reportEnd) > MAX_LABOR_DAYS) {
    throw new AppError("bad_request", `This file covers ${reportStart} to ${reportEnd}. Upload at most two months at a time.`);
  }
  const totals = laborTotals(parsed.entries);
  const warnings = [...parsed.warnings, ...parsed.entries.flatMap((e) => e.warnings.map((w) => `Row ${e.sourceRow} (${e.employeeName}): ${w}`))].slice(0, 200);

  const storageKey = `org/${ctx.organizationId}/loc/${ctx.locationId}/labor/${randomUUID()}.${check.type}`;
  await storage.put(storageKey, file.bytes, check.mime);
  return db.transaction(async (tx) => {
    const [doc] = await tx
      .insert(documents)
      .values({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        kind: "labor",
        storageKey,
        sha256,
        mime: check.mime,
        sizeBytes: file.bytes.length,
        originalName: safeFileName(file.name),
        uploadedBy: ctx.userId,
      })
      .returning();
    const [report] = await tx
      .insert(laborReports)
      .values({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        documentId: doc.id,
        startDate: reportStart,
        endDate: reportEnd,
        totalHours: totals.hours.toString(),
        totalPay: totals.pay.toDecimalPlaces(4).toString(),
        employerTaxes: totals.taxes.toDecimalPlaces(4).toString(),
        warnings,
        createdBy: ctx.userId,
      })
      .returning();
    for (let i = 0; i < parsed.entries.length; i += 500) {
      await tx.insert(laborEntries).values(
        parsed.entries.slice(i, i + 500).map((e) => ({
          organizationId: ctx.organizationId,
          locationId: ctx.locationId,
          reportId: report.id,
          employeeName: e.employeeName,
          jobTitle: e.jobTitle,
          startDate: e.startDate,
          endDate: e.endDate,
          regularHours: e.regularHours.toString(),
          overtimeHours: e.overtimeHours.toString(),
          hourlyRate: e.hourlyRate?.toString() ?? null,
          totalPay: e.totalPay?.toDecimalPlaces(4).toString() ?? null,
          employerTaxes: e.employerTaxes.toString(),
          sourceRow: e.sourceRow,
          raw: e.raw,
        })),
      );
    }
    await audit(tx, ctx, "labor.imported", "labor_report", report.id, { start: reportStart, end: reportEnd, rows: parsed.entries.length });
    return report;
  });
}

export async function listLaborReports(db: DbOrTx, ctx: LocationContext) {
  requirePermission(ctx, "labor:read");
  return db
    .select()
    .from(laborReports)
    .where(and(eq(laborReports.organizationId, ctx.organizationId), eq(laborReports.locationId, ctx.locationId)))
    .orderBy(desc(laborReports.startDate), desc(laborReports.createdAt))
    .limit(200);
}

async function overlappingApproved(db: DbOrTx, ctx: LocationContext, start: string, end: string, excludeId: string) {
  return db
    .select({ id: laborReports.id, startDate: laborReports.startDate, endDate: laborReports.endDate, totalPay: laborReports.totalPay })
    .from(laborReports)
    .where(
      and(
        eq(laborReports.organizationId, ctx.organizationId),
        eq(laborReports.locationId, ctx.locationId),
        eq(laborReports.status, "approved"),
        ne(laborReports.id, excludeId),
        lte(laborReports.startDate, end),
        gte(laborReports.endDate, start),
      ),
    );
}

export async function getLaborReport(db: DbOrTx, ctx: LocationContext, reportId: string) {
  requirePermission(ctx, "labor:read");
  if (!/^[0-9a-f-]{36}$/i.test(reportId)) throw new AppError("not_found", "Labor report not found.");
  const [report] = await db
    .select()
    .from(laborReports)
    .where(and(eq(laborReports.id, reportId), eq(laborReports.organizationId, ctx.organizationId), eq(laborReports.locationId, ctx.locationId)));
  if (!report) throw new AppError("not_found", "Labor report not found.");
  const entries = await db.select().from(laborEntries).where(eq(laborEntries.reportId, report.id)).orderBy(asc(laborEntries.employeeName), asc(laborEntries.startDate), asc(laborEntries.sourceRow));
  const conflicts = report.status === "needs_review" ? await overlappingApproved(db, ctx, report.startDate, report.endDate, report.id) : [];
  // Per-employee totals for the review screen.
  const byEmployee = new Map<string, { name: string; jobTitle: string | null; hours: ReturnType<typeof D>; pay: ReturnType<typeof D>; rows: number; missingPay: number }>();
  for (const e of entries) {
    const key = e.employeeName.toLowerCase();
    const cur = byEmployee.get(key) ?? { name: e.employeeName, jobTitle: e.jobTitle, hours: ZERO, pay: ZERO, rows: 0, missingPay: 0 };
    cur.hours = cur.hours.plus(e.regularHours).plus(e.overtimeHours);
    cur.pay = cur.pay.plus(e.totalPay ?? 0);
    cur.rows++;
    if (e.totalPay === null) cur.missingPay++;
    byEmployee.set(key, cur);
  }
  const employees = [...byEmployee.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => ({ ...e, hours: e.hours.toString(), pay: e.pay.toFixed(2) }));
  const sales = await salesForRange(db, ctx, report.startDate, report.endDate);
  const laborCost = D(report.totalPay).plus(report.employerTaxes);
  return {
    report,
    entries,
    employees,
    conflicts,
    sales,
    laborPercent: sales.netSales && sales.complete ? percentOf(laborCost, sales.netSales)?.toFixed(1) ?? null : null,
  };
}

/** Net sales from approved periods that sit entirely inside [from, to], and whether every day is covered. */
export async function salesForRange(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  const periods = await db
    .select({ startDate: salesPeriods.startDate, endDate: salesPeriods.endDate, netSales: salesPeriods.netSales, tips: salesPeriods.tips })
    .from(salesPeriods)
    .where(and(eq(salesPeriods.organizationId, ctx.organizationId), eq(salesPeriods.locationId, ctx.locationId), eq(salesPeriods.active, true), lte(salesPeriods.startDate, to), gte(salesPeriods.endDate, from)));
  const inside = periods.filter((p) => p.startDate >= from && p.endDate <= to);
  const straddling = periods.length - inside.length;
  const missing = missingDates(from, to, inside);
  const netSales = inside.length ? inside.reduce((s, p) => s.plus(p.netSales ?? 0), ZERO) : null;
  const tips = inside.reduce((s, p) => s.plus(p.tips ?? 0), ZERO);
  return { netSales: netSales?.toFixed(2) ?? null, tips: tips.toFixed(2), missingDays: missing.length, straddling, complete: missing.length === 0 && inside.length > 0 };
}

export async function approveLaborReport(db: Db, ctx: LocationContext, reportId: string, opts: { expectedVersion: number; replaceOverlapping?: boolean }) {
  requirePermission(ctx, "labor:manage");
  return db.transaction(async (tx) => {
    // Serialize approvals per location so two overlapping reports cannot both go live.
    await tx.select({ id: locations.id }).from(locations).where(eq(locations.id, ctx.locationId)).for("update");
    const [report] = await tx
      .select()
      .from(laborReports)
      .where(and(eq(laborReports.id, reportId), eq(laborReports.organizationId, ctx.organizationId), eq(laborReports.locationId, ctx.locationId)))
      .for("update");
    if (!report) throw new AppError("not_found", "Labor report not found.");
    if (report.status === "approved") return report;
    if (report.status !== "needs_review") throw new AppError("invalid_state", `This labor report is ${report.status}.`);
    if (report.version !== opts.expectedVersion) throw new AppError("conflict", "This report changed. Reload and try again.");
    const conflicts = await overlappingApproved(tx, ctx, report.startDate, report.endDate, report.id);
    if (conflicts.length && !opts.replaceOverlapping) {
      throw new AppError("overlap", "These dates overlap labor that is already approved. Replace it, or reject this file.", {
        conflicts: conflicts.map((c) => ({ startDate: c.startDate, endDate: c.endDate })),
      });
    }
    if (conflicts.length) {
      await tx
        .update(laborReports)
        .set({ status: "replaced", replacedById: report.id, updatedAt: new Date() })
        .where(inArray(laborReports.id, conflicts.map((c) => c.id)));
      await audit(tx, ctx, "labor.replaced", "labor_report", report.id, { replaced: conflicts.map((c) => c.id) });
    }
    const entries = await tx.select({ id: laborEntries.id, employeeName: laborEntries.employeeName, jobTitle: laborEntries.jobTitle }).from(laborEntries).where(eq(laborEntries.reportId, report.id));
    const ids = await ensureStaff(tx, ctx, entries.map((e) => ({ name: e.employeeName, jobTitle: e.jobTitle })));
    const byStaff = new Map<string, string[]>();
    for (const e of entries) {
      const sid = ids.get(e.employeeName.replace(/\s+/g, " ").trim().toLowerCase());
      if (sid) byStaff.set(sid, [...(byStaff.get(sid) ?? []), e.id]);
    }
    for (const [sid, entryIds] of byStaff) {
      for (let i = 0; i < entryIds.length; i += 500) {
        await tx.update(laborEntries).set({ staffId: sid }).where(inArray(laborEntries.id, entryIds.slice(i, i + 500)));
      }
    }
    const [approved] = await tx
      .update(laborReports)
      .set({ status: "approved", approvedBy: ctx.userId, approvedAt: new Date(), version: report.version + 1, updatedAt: new Date() })
      .where(eq(laborReports.id, report.id))
      .returning();
    await audit(tx, ctx, "labor.approved", "labor_report", report.id, { entries: entries.length });
    return approved;
  });
}

export async function rejectLaborReport(db: Db, ctx: LocationContext, reportId: string) {
  requirePermission(ctx, "labor:manage");
  const [r] = await db
    .update(laborReports)
    .set({ status: "rejected", updatedAt: new Date() })
    .where(and(eq(laborReports.id, reportId), eq(laborReports.locationId, ctx.locationId), eq(laborReports.organizationId, ctx.organizationId), eq(laborReports.status, "needs_review")))
    .returning();
  if (!r) throw new AppError("invalid_state", "Only labor files waiting for review can be rejected.");
  await audit(db, ctx, "labor.rejected", "labor_report", r.id);
  return r;
}

/**
 * Delete a labor report and its uploaded file, at any status, so a mistake can be
 * fixed by uploading the right file. Its pay stops counting toward labor cost;
 * reports it replaced earlier are not brought back (delete those too and upload again).
 */
export async function deleteLaborReport(db: Db, storage: Storage, ctx: LocationContext, reportId: string) {
  requirePermission(ctx, "labor:manage");
  if (!/^[0-9a-f-]{36}$/i.test(reportId)) throw new AppError("not_found", "Labor report not found.");
  const removed = await db.transaction(async (tx) => {
    const [report] = await tx
      .select()
      .from(laborReports)
      .where(and(eq(laborReports.id, reportId), eq(laborReports.organizationId, ctx.organizationId), eq(laborReports.locationId, ctx.locationId)))
      .for("update");
    if (!report) throw new AppError("not_found", "Labor report not found.");
    const [doc] = report.documentId ? await tx.select().from(documents).where(eq(documents.id, report.documentId)) : [];
    await tx.update(laborReports).set({ replacedById: null }).where(eq(laborReports.replacedById, report.id));
    await tx.delete(laborReports).where(eq(laborReports.id, report.id)); // entries cascade
    if (doc) await tx.delete(documents).where(eq(documents.id, doc.id));
    await audit(tx, ctx, "labor.deleted", "labor_report", report.id, {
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

/** Approved labor reports with labor % against sales for the same dates, newest first. */
export async function laborSummary(db: DbOrTx, ctx: LocationContext, opts: { limit?: number } = {}) {
  requirePermission(ctx, "labor:read");
  const [loc] = await db.select({ target: locations.laborTargetPercent }).from(locations).where(eq(locations.id, ctx.locationId));
  const reports = await db
    .select()
    .from(laborReports)
    .where(and(eq(laborReports.organizationId, ctx.organizationId), eq(laborReports.locationId, ctx.locationId), eq(laborReports.status, "approved")))
    .orderBy(desc(laborReports.startDate))
    .limit(opts.limit ?? 26);
  const rows = [];
  for (const r of reports) {
    const sales = await salesForRange(db, ctx, r.startDate, r.endDate);
    const cost = D(r.totalPay).plus(r.employerTaxes);
    const pct = sales.netSales ? percentOf(cost, sales.netSales) : null;
    rows.push({
      id: r.id,
      startDate: r.startDate,
      endDate: r.endDate,
      hours: D(r.totalHours).toFixed(2),
      pay: D(r.totalPay).toFixed(2),
      employerTaxes: D(r.employerTaxes).toFixed(2),
      laborCost: cost.toFixed(2),
      netSales: sales.netSales,
      laborPercent: pct?.toFixed(1) ?? null,
      partial: !sales.complete,
      salesNote: !sales.netSales
        ? "No approved sales for these dates."
        : sales.missingDays
          ? `Sales are missing for ${sales.missingDays} day${sales.missingDays === 1 ? "" : "s"}${sales.straddling ? ", and a sales period crosses the start or end" : ""}.`
          : null,
    });
  }
  return { target: loc?.target ?? null, rows };
}

/** Hours per staff member from approved labor rows inside [from, to], for tip splitting. */
export async function hoursByStaff(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  requirePermission(ctx, "labor:read");
  const rows = await db
    .select({ staffId: laborEntries.staffId, startDate: laborEntries.startDate, endDate: laborEntries.endDate, regular: laborEntries.regularHours, overtime: laborEntries.overtimeHours })
    .from(laborEntries)
    .innerJoin(laborReports, eq(laborReports.id, laborEntries.reportId))
    .where(
      and(
        eq(laborEntries.organizationId, ctx.organizationId),
        eq(laborEntries.locationId, ctx.locationId),
        eq(laborReports.status, "approved"),
        gte(laborEntries.startDate, from),
        lte(laborEntries.endDate, to),
      ),
    );
  const out = new Map<string, string>();
  for (const r of rows) {
    if (!r.staffId) continue;
    out.set(r.staffId, D(out.get(r.staffId) ?? 0).plus(r.regular).plus(r.overtime).toString());
  }
  return out;
}

function overlapDays(aStart: string, aEnd: string, bStart: string, bEnd: string) {
  const s = aStart > bStart ? aStart : bStart;
  const e = aEnd < bEnd ? aEnd : bEnd;
  return e < s ? 0 : daysBetweenInclusive(s, e);
}

/**
 * Estimates for a tip split over [from, to]. Labor rows and sales periods that only partly
 * overlap the dates count in proportion to the days that overlap (a 15-day report with 7 days
 * inside counts 7/15). Anything estimated this way is flagged, so the manager can check it.
 */
export async function tipSplitInputs(db: DbOrTx, ctx: LocationContext, from: string, to: string) {
  requirePermission(ctx, "labor:read");
  const labor = await db
    .select({ staffId: laborEntries.staffId, startDate: laborEntries.startDate, endDate: laborEntries.endDate, regular: laborEntries.regularHours, overtime: laborEntries.overtimeHours })
    .from(laborEntries)
    .innerJoin(laborReports, eq(laborReports.id, laborEntries.reportId))
    .where(
      and(
        eq(laborEntries.organizationId, ctx.organizationId),
        eq(laborEntries.locationId, ctx.locationId),
        eq(laborReports.status, "approved"),
        lte(laborEntries.startDate, to),
        gte(laborEntries.endDate, from),
      ),
    );
  const hours = new Map<string, string>();
  let hoursEstimated = false;
  const laborCovered: { startDate: string; endDate: string }[] = [];
  for (const r of labor) {
    if (!r.staffId) continue;
    const days = daysBetweenInclusive(r.startDate, r.endDate);
    const inside = overlapDays(r.startDate, r.endDate, from, to);
    if (inside < days) hoursEstimated = true;
    const h = D(r.regular).plus(r.overtime).times(inside).div(days);
    hours.set(r.staffId, D(hours.get(r.staffId) ?? 0).plus(h).toDecimalPlaces(2).toString());
    laborCovered.push({ startDate: r.startDate, endDate: r.endDate });
  }
  const periods = await db
    .select({ startDate: salesPeriods.startDate, endDate: salesPeriods.endDate, tips: salesPeriods.tips })
    .from(salesPeriods)
    .where(and(eq(salesPeriods.organizationId, ctx.organizationId), eq(salesPeriods.locationId, ctx.locationId), eq(salesPeriods.active, true), lte(salesPeriods.startDate, to), gte(salesPeriods.endDate, from)));
  let tips = ZERO;
  let tipsEstimated = false;
  for (const p of periods) {
    const days = daysBetweenInclusive(p.startDate, p.endDate);
    const inside = overlapDays(p.startDate, p.endDate, from, to);
    if (inside < days) tipsEstimated = true;
    tips = tips.plus(D(p.tips).times(inside).div(days));
  }
  return {
    hours,
    hoursEstimated,
    daysWithoutLabor: missingDates(from, to, laborCovered).length,
    tips: tips.toDecimalPlaces(2).toFixed(2),
    tipsEstimated,
    daysWithoutSales: missingDates(from, to, periods).length,
  };
}
