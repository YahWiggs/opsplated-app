import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db, DbOrTx } from "@/db/client";
import { documents, laborEntries, laborReports, locations, salesPeriods, staffMembers } from "@/db/schema";
import { checkUpload, safeFileName } from "@/domain/files";
import { documentHash } from "@/domain/invoices/duplicates";
import { normalizeDate } from "@/domain/invoices/tabularExtractor";
import { employerTaxes, KNOWN_LABOR_HEADERS, LaborEntryDraft, laborTotals, mapLaborHeaders, overtimePremium, parseLaborRows } from "@/domain/labor/laborImport";
import { D, parseAmount, percentOf, ZERO } from "@/domain/money";
import { overtimeRateFor, weeklySalary } from "@/domain/schedule";
import { daysBetweenInclusive, missingDates } from "@/domain/sales/sales";
import { parseCsvTable, parseXlsxTable } from "@/domain/spreadsheets";
import { audit, LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import type { Storage } from "../storage";
import { closedDays } from "./closures";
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

  const read = await readLaborFile(file.bytes, check.type as "csv" | "xlsx", { startDate: pStart, endDate: pEnd });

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
        startDate: read.startDate,
        endDate: read.endDate,
        totalHours: read.totals.hours.toString(),
        totalPay: read.totals.pay.toDecimalPlaces(4).toString(),
        employerTaxes: read.totals.taxes.toDecimalPlaces(4).toString(),
        warnings: read.warnings,
        createdBy: ctx.userId,
      })
      .returning();
    await insertEntries(tx, ctx, report.id, read.entries);
    await recalcPayFromRates(tx, ctx);
    await audit(tx, ctx, "labor.imported", "labor_report", report.id, { start: read.startDate, end: read.endDate, rows: read.entries.length });
    const [fresh] = await tx.select().from(laborReports).where(eq(laborReports.id, report.id));
    return fresh;
  });
}

/** Parse a labor file's bytes. Throws when rows cannot be read or the dates are out of bounds. */
async function readLaborFile(bytes: Uint8Array, type: "csv" | "xlsx", period: { startDate: string | null; endDate: string | null }, fallback?: { startDate: string; endDate: string }) {
  const table = type === "csv" ? parseCsvTable(bytes, KNOWN_LABOR_HEADERS) : await parseXlsxTable(bytes, KNOWN_LABOR_HEADERS);
  // Payroll summaries often print the period above the table ("Pay Period: 12/01/2026 - 12/15/2026").
  let start = period.startDate;
  let end = period.endDate;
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
  if (!start && fallback) {
    start = fallback.startDate;
    end = fallback.endDate;
  }
  const parsed = parseLaborRows(table.headers, table.rows, table.firstRowNumber, { startDate: start, endDate: end });
  if (parsed.errors.length) {
    throw new AppError("bad_request", "Some rows could not be read. Fix them and upload again.", { rows: parsed.errors.slice(0, 20) });
  }
  if (!parsed.entries.length) throw new AppError("bad_request", "No labor rows were found in this file.");
  const startDate = parsed.startDate!;
  const endDate = parsed.endDate!;
  if (daysBetweenInclusive(startDate, endDate) > MAX_LABOR_DAYS) {
    throw new AppError("bad_request", `This file covers ${startDate} to ${endDate}. Upload at most two months at a time.`);
  }
  const warnings = [...parsed.warnings, ...parsed.entries.flatMap((e) => e.warnings.map((w) => `Row ${e.sourceRow} (${e.employeeName}): ${w}`))].slice(0, 200);
  return { entries: parsed.entries, warnings, startDate, endDate, totals: laborTotals(parsed.entries) };
}

async function insertEntries(tx: DbOrTx, ctx: LocationContext, reportId: string, entries: LaborEntryDraft[]) {
  for (let i = 0; i < entries.length; i += 500) {
    await tx.insert(laborEntries).values(
      entries.slice(i, i + 500).map((e) => ({
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        reportId,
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
}

/**
 * Work out pay for labor rows that have hours but no pay in the file, from each person's
 * pay rate on the staff list (overtime at 1.5×, or the regular rate when the location has "No
 * overtime rate" on). Rows whose pay came from the file keep it, except that the same setting
 * takes their extra overtime pay out, and puts it back when it is turned off. Runs for the whole location, so a changed rate updates every report that uses it,
 * then refreshes the totals of reports still in use. Salaried staff cost their salary for the
 * report's dates instead, whatever their hours or the file say.
 */
export async function recalcPayFromRates(tx: DbOrTx, ctx: LocationContext) {
  // The lock keeps a labor file from being priced on the old setting while the setting changes.
  const [loc] = await tx.select({ noOvertimeRate: locations.noOvertimeRate }).from(locations).where(eq(locations.id, ctx.locationId)).for("share");
  const noOvertimeRate = loc?.noOvertimeRate ?? false;
  const overtimeRate = overtimeRateFor(noOvertimeRate);
  const staff = await tx
    .select({ id: staffMembers.id, name: staffMembers.name, rate: staffMembers.hourlyRate, salaryAmount: staffMembers.salaryAmount, salaryPeriod: staffMembers.salaryPeriod })
    .from(staffMembers)
    .where(and(eq(staffMembers.organizationId, ctx.organizationId), eq(staffMembers.locationId, ctx.locationId)));
  const inUse = sql`${laborEntries.reportId} in (select ${laborReports.id} from ${laborReports} where ${laborReports.locationId} = ${ctx.locationId} and ${laborReports.status} in ('needs_review', 'approved'))`;
  // Put back what salaries replaced, so everything below starts from the file's own pay.
  await tx
    .update(laborEntries)
    .set({ totalPay: sql`${laborEntries.filePay}`, filePay: null, payFromSalary: false })
    .where(and(eq(laborEntries.organizationId, ctx.organizationId), eq(laborEntries.locationId, ctx.locationId), inUse, eq(laborEntries.payFromSalary, true)));
  const base = and(eq(laborEntries.organizationId, ctx.organizationId), eq(laborEntries.locationId, ctx.locationId), inUse, or(isNull(laborEntries.totalPay), eq(laborEntries.payFromRate, true)));
  for (const s of staff) {
    const who = or(eq(laborEntries.staffId, s.id), and(isNull(laborEntries.staffId), sql`lower(${laborEntries.employeeName}) = lower(${s.name})`));
    if (s.rate !== null) {
      await tx
        .update(laborEntries)
        .set({
          hourlyRate: s.rate,
          totalPay: sql`round(${laborEntries.regularHours} * ${s.rate}::numeric + ${laborEntries.overtimeHours} * ${s.rate}::numeric * ${overtimeRate}::numeric, 2)`,
          payFromRate: true,
        })
        .where(and(base, who));
    } else {
      await tx.update(laborEntries).set({ hourlyRate: null, totalPay: null, payFromRate: false }).where(and(base, who, eq(laborEntries.payFromRate, true)));
    }
  }
  await applyOvertimePremium(tx, and(eq(laborEntries.organizationId, ctx.organizationId), eq(laborEntries.locationId, ctx.locationId), inUse, eq(laborEntries.payFromRate, false))!, noOvertimeRate);
  for (const s of staff) {
    const weekly = weeklySalary(s.salaryAmount, s.salaryPeriod);
    if (weekly) await applySalary(tx, ctx, s, weekly.toString());
  }
  await tx
    .update(laborReports)
    .set({ totalPay: sql`(select coalesce(sum(${laborEntries.totalPay}), 0) from ${laborEntries} where ${laborEntries.reportId} = ${laborReports.id})` })
    .where(and(eq(laborReports.organizationId, ctx.organizationId), eq(laborReports.locationId, ctx.locationId), inArray(laborReports.status, ["needs_review", "approved"])));
}

/**
 * Replace one person's pay in every report still in use with their salary for the report's dates,
 * shared across their rows by hours (evenly when they have none). Rounding a running total keeps
 * the rows adding up to the salary exactly.
 */
async function applySalary(tx: DbOrTx, ctx: LocationContext, s: { id: string; name: string }, weekly: string) {
  await tx.execute(sql`
    with mine as (
      select e.id, e.report_id, e.source_row,
        ${weekly}::numeric / 7 * (r.end_date - r.start_date + 1) as salary,
        case when sum(e.regular_hours + e.overtime_hours) over (partition by e.report_id) > 0 then e.regular_hours + e.overtime_hours else 1 end as weight
      from labor_entries e
      join labor_reports r on r.id = e.report_id
      where e.organization_id = ${ctx.organizationId} and e.location_id = ${ctx.locationId}
        and r.location_id = ${ctx.locationId} and r.status in ('needs_review', 'approved')
        and (e.staff_id = ${s.id} or (e.staff_id is null and lower(e.employee_name) = lower(${s.name})))
    ), running as (
      select id, salary, weight,
        sum(weight) over (partition by report_id) as total,
        sum(weight) over (partition by report_id order by source_row, id rows unbounded preceding) as upto
      from mine
    )
    update labor_entries e
    set total_pay = round(salary * upto / total, 2) - round(salary * (upto - weight) / total, 2),
      file_pay = case when e.pay_from_rate then null else e.total_pay end,
      hourly_rate = case when e.pay_from_rate then null else e.hourly_rate end,
      pay_from_rate = false,
      pay_from_salary = true
    from running
    where running.id = e.id`);
}

/** Take extra overtime pay out of pay that came from a file, or put it back. Safe to run again. */
async function applyOvertimePremium(tx: DbOrTx, fromFile: SQL, remove: boolean) {
  if (remove) {
    const unknown = await tx
      .select()
      .from(laborEntries)
      .where(and(fromFile, isNull(laborEntries.overtimePremium), isNotNull(laborEntries.totalPay), gt(laborEntries.overtimeHours, "0")));
    for (const e of unknown) {
      const raw = (e.raw ?? {}) as Record<string, string>;
      await tx.update(laborEntries).set({ overtimePremium: overtimePremium(raw, mapLaborHeaders(Object.keys(raw)), e).toString() }).where(eq(laborEntries.id, e.id));
    }
  }
  await tx
    .update(laborEntries)
    .set({ totalPay: remove ? sql`${laborEntries.totalPay} - ${laborEntries.overtimePremium}` : sql`${laborEntries.totalPay} + ${laborEntries.overtimePremium}`, premiumRemoved: remove })
    .where(and(fromFile, eq(laborEntries.premiumRemoved, !remove), gt(laborEntries.overtimePremium, "0")));
}

/**
 * Read a waiting labor file again from the stored upload, replacing its rows. Used after the
 * importer learns a new layout, so the manager does not have to upload the same file again.
 */
export async function rereadLaborReport(db: Db, storage: Storage, ctx: LocationContext, reportId: string, expectedVersion: number) {
  requirePermission(ctx, "labor:manage");
  if (!/^[0-9a-f-]{36}$/i.test(reportId)) throw new AppError("not_found", "Labor report not found.");
  const [row] = await db
    .select({ report: laborReports, doc: documents })
    .from(laborReports)
    .leftJoin(documents, eq(documents.id, laborReports.documentId))
    .where(and(eq(laborReports.id, reportId), eq(laborReports.organizationId, ctx.organizationId), eq(laborReports.locationId, ctx.locationId)));
  if (!row) throw new AppError("not_found", "Labor report not found.");
  if (row.report.status !== "needs_review") throw new AppError("invalid_state", "Only labor files waiting for review can be read again.");
  if (!row.doc) throw new AppError("invalid_state", "The original file for this report is not stored, so upload it again.");
  const bytes = await storage.get(row.doc.storageKey);
  const check = checkUpload(bytes, row.doc.originalName ?? "labor.csv", ["csv", "xlsx"]);
  if (!check.ok) throw new AppError("unsupported_file", check.reason);
  const read = await readLaborFile(bytes, check.type as "csv" | "xlsx", { startDate: null, endDate: null }, { startDate: row.report.startDate, endDate: row.report.endDate });
  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(laborReports).where(eq(laborReports.id, reportId)).for("update");
    if (locked.status !== "needs_review") throw new AppError("invalid_state", "Only labor files waiting for review can be read again.");
    if (locked.version !== expectedVersion) throw new AppError("conflict", "This report changed. Reload and try again.");
    await tx.delete(laborEntries).where(eq(laborEntries.reportId, reportId));
    await insertEntries(tx, ctx, reportId, read.entries);
    await tx
      .update(laborReports)
      .set({
        startDate: read.startDate,
        endDate: read.endDate,
        totalHours: read.totals.hours.toString(),
        totalPay: read.totals.pay.toDecimalPlaces(4).toString(),
        employerTaxes: read.totals.taxes.toDecimalPlaces(4).toString(),
        warnings: read.warnings,
        version: locked.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(laborReports.id, reportId));
    await recalcPayFromRates(tx, ctx);
    await audit(tx, ctx, "labor.reread", "labor_report", reportId, { rows: read.entries.length });
    const [fresh] = await tx.select().from(laborReports).where(eq(laborReports.id, reportId));
    return fresh;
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
  const staff = await db
    .select({ id: staffMembers.id, name: staffMembers.name, rate: staffMembers.hourlyRate, salaryAmount: staffMembers.salaryAmount, salaryPeriod: staffMembers.salaryPeriod, hireDate: staffMembers.hireDate, active: staffMembers.active })
    .from(staffMembers)
    .where(and(eq(staffMembers.organizationId, ctx.organizationId), eq(staffMembers.locationId, ctx.locationId)));
  const staffRate = new Map(staff.map((s) => [s.name.toLowerCase(), s.rate]));
  type Person = { name: string; jobTitle: string | null; hours: ReturnType<typeof D>; overtime: ReturnType<typeof D>; pay: ReturnType<typeof D>; rows: number; missingPay: number; fileRate: string | null; salaried: boolean };
  const byEmployee = new Map<string, Person>();
  for (const e of entries) {
    const key = e.employeeName.toLowerCase();
    const cur = byEmployee.get(key) ?? { name: e.employeeName, jobTitle: e.jobTitle, hours: ZERO, overtime: ZERO, pay: ZERO, rows: 0, missingPay: 0, fileRate: null, salaried: false };
    cur.hours = cur.hours.plus(e.regularHours).plus(e.overtimeHours);
    cur.overtime = cur.overtime.plus(e.overtimeHours);
    cur.pay = cur.pay.plus(e.totalPay ?? 0);
    cur.rows++;
    if (e.totalPay === null) cur.missingPay++;
    if (!e.payFromRate && e.hourlyRate !== null) cur.fileRate = e.hourlyRate;
    if (e.payFromSalary) cur.salaried = true;
    byEmployee.set(key, cur);
  }
  const employees = [...byEmployee.entries()]
    .sort((a, b) => a[1].name.localeCompare(b[1].name))
    .map(([key, e]) => ({
      ...e,
      hours: e.hours.toString(),
      overtime: e.overtime.toString(),
      pay: e.pay.toFixed(2),
      rate: e.fileRate ?? staffRate.get(key) ?? null,
      rateSource: e.fileRate ? ("file" as const) : staffRate.get(key) ? ("staff" as const) : null,
    }));
  const inFile = new Set(entries.flatMap((e) => (e.staffId ? [e.staffId, e.employeeName.toLowerCase()] : [e.employeeName.toLowerCase()])));
  /** Salaried staff the file leaves out. Their salary isn't in its labor cost. */
  const salariedNotInFile = staff
    .filter((s) => s.active && s.salaryAmount !== null && (!s.hireDate || s.hireDate <= report.endDate) && !inFile.has(s.id) && !inFile.has(s.name.toLowerCase()))
    .map((s) => s.name)
    .sort();
  const sales = await salesForRange(db, ctx, report.startDate, report.endDate);
  const [loc] = await db.select({ noOvertimeRate: locations.noOvertimeRate, payrollTaxPercent: locations.payrollTaxPercent }).from(locations).where(eq(locations.id, ctx.locationId));
  const taxes = employerTaxes(report.totalPay, report.employerTaxes, loc?.payrollTaxPercent ?? 0);
  const laborCost = D(report.totalPay).plus(taxes);
  return {
    /** From the file, or the store's payroll tax percent. */
    taxes: taxes.toFixed(2),
    laborCost: laborCost.toFixed(2),
    noOvertimeRate: loc?.noOvertimeRate ?? false,
    report,
    entries,
    employees,
    salariedNotInFile,
    conflicts,
    sales,
    laborPercent: sales.netSales && sales.complete ? percentOf(laborCost, sales.netSales)?.toFixed(1) ?? null : null,
  };
}

/**
 * Net sales from approved periods that sit entirely inside [from, to], and whether every open day is
 * covered. Pass `closed` when it's already loaded for these dates.
 */
export async function salesForRange(db: DbOrTx, ctx: LocationContext, from: string, to: string, closed?: Map<string, string>) {
  const closedOn = closed ?? (await closedDays(db, ctx, from, to));
  const periods = await db
    .select({ startDate: salesPeriods.startDate, endDate: salesPeriods.endDate, netSales: salesPeriods.netSales, tips: salesPeriods.tips })
    .from(salesPeriods)
    .where(and(eq(salesPeriods.organizationId, ctx.organizationId), eq(salesPeriods.locationId, ctx.locationId), eq(salesPeriods.active, true), lte(salesPeriods.startDate, to), gte(salesPeriods.endDate, from)));
  const inside = periods.filter((p) => p.startDate >= from && p.endDate <= to);
  const straddling = periods.length - inside.length;
  const missing = missingDates(from, to, inside).filter((d) => !closedOn.has(d));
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
    // Learn pay rates from files that include them, for anyone whose rate is not set yet.
    const fileRates = await tx
      .select({ staffId: laborEntries.staffId, rate: laborEntries.hourlyRate })
      .from(laborEntries)
      .where(and(eq(laborEntries.reportId, report.id), eq(laborEntries.payFromRate, false), isNotNull(laborEntries.hourlyRate), isNotNull(laborEntries.staffId)))
      .orderBy(desc(laborEntries.endDate));
    const learned = new Map<string, string>();
    for (const r of fileRates) if (!learned.has(r.staffId!) && D(r.rate!).gt(0)) learned.set(r.staffId!, r.rate!);
    for (const [sid, rate] of learned) {
      await tx.update(staffMembers).set({ hourlyRate: rate, updatedAt: new Date() }).where(and(eq(staffMembers.id, sid), isNull(staffMembers.hourlyRate)));
    }
    await recalcPayFromRates(tx, ctx);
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
  const [loc] = await db.select({ target: locations.laborTargetPercent, noOvertimeRate: locations.noOvertimeRate, payrollTaxPercent: locations.payrollTaxPercent }).from(locations).where(eq(locations.id, ctx.locationId));
  const reports = await db
    .select()
    .from(laborReports)
    .where(and(eq(laborReports.organizationId, ctx.organizationId), eq(laborReports.locationId, ctx.locationId), eq(laborReports.status, "approved")))
    .orderBy(desc(laborReports.startDate))
    .limit(opts.limit ?? 26);
  const rows = [];
  const dates = reports.flatMap((r) => [r.startDate, r.endDate]).sort();
  const closed = dates.length ? await closedDays(db, ctx, dates[0], dates[dates.length - 1]) : new Map<string, string>();
  for (const r of reports) {
    const sales = await salesForRange(db, ctx, r.startDate, r.endDate, closed);
    const taxes = employerTaxes(r.totalPay, r.employerTaxes, loc?.payrollTaxPercent ?? 0);
    const cost = D(r.totalPay).plus(taxes);
    const pct = sales.netSales ? percentOf(cost, sales.netSales) : null;
    rows.push({
      id: r.id,
      startDate: r.startDate,
      endDate: r.endDate,
      hours: D(r.totalHours).toFixed(2),
      pay: D(r.totalPay).toFixed(2),
      employerTaxes: taxes.toFixed(2),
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
  return { target: loc?.target ?? null, noOvertimeRate: loc?.noOvertimeRate ?? false, rows };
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
  const closed = await closedDays(db, ctx, from, to);
  const openDays = (dates: string[]) => dates.filter((d) => !closed.has(d)).length;
  return {
    hours,
    hoursEstimated,
    daysWithoutLabor: openDays(missingDates(from, to, laborCovered)),
    tips: tips.toDecimalPlaces(2).toFixed(2),
    tipsEstimated,
    daysWithoutSales: openDays(missingDates(from, to, periods)),
  };
}

/**
 * Set or clear a staff member's hourly pay rate, then rework pay on labor rows that use it.
 * `who` is a staff id, or a name from a labor file (the person is added to the staff list if new).
 */
export async function setStaffRate(db: Db, ctx: LocationContext, who: { staffId: string } | { name: string }, rawRate: string | null) {
  requirePermission(ctx, "labor:manage");
  if ("staffId" in who && !/^[0-9a-f-]{36}$/i.test(who.staffId)) throw new AppError("not_found", "Staff member not found.");
  let rate: string | null = null;
  if (rawRate !== null && rawRate.trim() !== "") {
    const v = parseAmount(rawRate);
    if (v === null || v.lt(0) || v.gt(1000)) throw new AppError("bad_request", "Enter an hourly rate between 0 and 1,000.");
    rate = v.toDecimalPlaces(4).toString();
  }
  return db.transaction(async (tx) => {
    let staffId: string | undefined;
    if ("staffId" in who) staffId = who.staffId;
    else {
      const name = who.name.replace(/\s+/g, " ").trim();
      if (name.length < 2 || name.length > 120) throw new AppError("bad_request", "Enter a name between 2 and 120 characters.");
      staffId = (await ensureStaff(tx, ctx, [{ name, jobTitle: null }])).get(name.toLowerCase());
    }
    if (!staffId) throw new AppError("not_found", "Staff member not found.");
    const [s] = await tx
      .update(staffMembers)
      .set({ hourlyRate: rate, updatedAt: new Date() })
      .where(and(eq(staffMembers.id, staffId), eq(staffMembers.organizationId, ctx.organizationId), eq(staffMembers.locationId, ctx.locationId)))
      .returning();
    if (!s) throw new AppError("not_found", "Staff member not found.");
    await recalcPayFromRates(tx, ctx);
    await audit(tx, ctx, "staff.rate_set", "staff_member", s.id, { rate });
    return s;
  });
}
