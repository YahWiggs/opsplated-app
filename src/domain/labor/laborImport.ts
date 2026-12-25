import { normalizeDate } from "@/domain/invoices/tabularExtractor";
import { D, Decimal, parseAmount, ZERO } from "@/domain/money";

/**
 * Labor file parsing. Reads time-card exports (one row per shift or day) and
 * payroll summaries (one row per employee for a pay period) from POS, scheduling
 * and payroll systems by matching common column names. Pure: no database.
 */

export const LABOR_FIELDS = [
  "employee",
  "first_name",
  "last_name",
  "job",
  "date",
  "start_date",
  "end_date",
  "clock_in",
  "clock_out",
  "break_minutes",
  "regular_hours",
  "overtime_hours",
  "overtime_hours_2",
  "total_hours",
  "hourly_rate",
  "regular_pay",
  "overtime_pay",
  "other_pay",
  "total_pay",
  "employer_taxes",
] as const;
export type LaborField = (typeof LABOR_FIELDS)[number];

/** Header aliases, after lowercasing and turning punctuation into spaces. Order sets priority. */
const ALIASES: Record<LaborField, string[]> = {
  employee: ["employee", "employee name", "name", "team member", "team member name", "staff", "staff member", "staff name", "worker", "full name", "employee full name"],
  first_name: ["first name", "employee first name", "first"],
  last_name: ["last name", "employee last name", "last"],
  job: ["job", "job title", "role", "position", "department", "job name", "job code"],
  date: ["date", "business date", "work date", "shift date", "day", "clock in date", "in date"],
  start_date: ["start date", "period start", "pay period start", "pay period start date", "period start date", "from", "from date", "week start"],
  end_date: ["end date", "period end", "pay period end", "pay period end date", "period end date", "to", "to date", "through", "week ending", "week end"],
  clock_in: ["clock in", "clock in time", "time in", "in", "in time", "punch in", "start time", "shift start"],
  clock_out: ["clock out", "clock out time", "time out", "out", "out time", "punch out", "end time", "shift end"],
  break_minutes: ["break minutes", "unpaid break minutes", "break mins", "unpaid break", "break"],
  regular_hours: ["regular hours", "reg hours", "reg hrs", "regular hrs", "regular time", "reg time", "regular", "reg"],
  overtime_hours: ["overtime hours", "ot hours", "ot hrs", "overtime hrs", "overtime time", "overtime", "ot", "daily overtime", "daily ot"],
  // QU's Labor Summary splits overtime into daily and weekly columns; the two are added together.
  overtime_hours_2: ["weekly overtime", "weekly ot"],
  total_hours: ["total hours", "hours", "hours worked", "total hrs", "hrs", "paid hours", "actual hours", "total paid hours", "worked hours", "total time"],
  hourly_rate: ["rate", "hourly rate", "pay rate", "wage", "hourly wage", "base rate", "wage rate", "regular rate"],
  regular_pay: ["regular pay", "reg pay", "regular wages", "regular earnings", "regular amount"],
  overtime_pay: ["overtime pay", "ot pay", "overtime wages", "overtime earnings", "ot earnings", "ot amount", "overtime amount"],
  other_pay: ["other pay", "other earnings", "bonus", "bonuses", "salary"],
  total_pay: ["total pay", "gross pay", "gross", "total earnings", "total wages", "wages", "labor cost", "total labor cost", "total labor", "total cost", "earnings", "gross wages", "gross earnings", "pay", "total"],
  employer_taxes: ["employer taxes", "employer tax", "payroll taxes", "er taxes", "employer payroll taxes", "taxes employer"],
};

export function normalizeHeader(h: string) {
  return h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export const KNOWN_LABOR_HEADERS = Object.values(ALIASES).flat();

/** Map each recognised field to the first header that names it. */
export function mapLaborHeaders(headers: string[]): Partial<Record<LaborField, string>> {
  const map: Partial<Record<LaborField, string>> = {};
  const used = new Set<string>();
  for (const field of LABOR_FIELDS) {
    for (const alias of ALIASES[field]) {
      const h = headers.find((x) => !used.has(x) && normalizeHeader(x) === alias);
      if (h) {
        map[field] = h;
        used.add(h);
        break;
      }
    }
  }
  return map;
}

export interface LaborEntryDraft {
  sourceRow: number;
  employeeName: string;
  jobTitle: string | null;
  startDate: string;
  endDate: string;
  regularHours: Decimal;
  overtimeHours: Decimal;
  hourlyRate: Decimal | null;
  totalPay: Decimal | null;
  employerTaxes: Decimal;
  warnings: string[];
  raw: Record<string, string>;
}

export interface ParsedLaborFile {
  entries: LaborEntryDraft[];
  errors: { row: number; errors: string[] }[];
  warnings: string[];
  startDate: string | null;
  endDate: string | null;
}

/** "9:30 AM", "21:15", "12/14/2026 9:30 PM" or "2026-12-14 21:15". Returns minutes after midnight and an optional date. */
export function parseClock(raw: string): { date: string | null; minutes: number } | null {
  const s = raw.trim();
  if (!s) return null;
  const m = s.match(/^(?:(\S+)[ T]+)?(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?m?\.?$/i);
  if (!m) return null;
  let h = +m[2];
  const min = +m[3];
  if (min > 59) return null;
  const ap = m[4]?.toLowerCase();
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === "a" && h === 12) h = 0;
    if (ap === "p" && h !== 12) h += 12;
  } else if (h > 23) return null;
  const date = m[1] ? normalizeDate(m[1]) : null;
  if (m[1] && !date) return null;
  return { date, minutes: h * 60 + min };
}

function hoursFromClock(inRaw: string, outRaw: string, breakMinutes: Decimal | null): Decimal | null {
  const a = parseClock(inRaw);
  const b = parseClock(outRaw);
  if (!a || !b) return null;
  let minutes = b.minutes - a.minutes;
  if (a.date && b.date && b.date !== a.date) {
    const days = Math.round((Date.parse(b.date) - Date.parse(a.date)) / 86_400_000);
    minutes += days * 1440;
  } else if (minutes < 0) minutes += 1440; // shift past midnight
  if (minutes < 0 || minutes > 24 * 60) return null;
  let h = D(minutes).div(60);
  if (breakMinutes) h = h.minus(breakMinutes.div(60));
  return h.lt(0) ? null : h.toDecimalPlaces(4);
}

/** "LOPEZ, YAJAIRA " → "Yajaira Lopez"; "Cortez, Mauda" → "Mauda Cortez". Other names are kept as written. */
export function displayName(raw: string): string {
  let name = raw.replace(/\s+/g, " ").trim();
  const m = name.match(/^([^,]+),\s*([^,]+)$/);
  if (m) name = `${m[2].trim()} ${m[1].trim()}`;
  if (name === name.toUpperCase() && /[A-Z]/.test(name)) {
    name = name.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());
  }
  return name.slice(0, 120);
}

const TOTAL_ROW = /^(grand\s+)?totals?\b|^sub\s*-?\s*total|^all employees$|^report total/i;

/**
 * Parse rows into labor entries. `period` is used when the file has no date
 * per row (a payroll summary); a date or start/end on the row always wins.
 */
export function parseLaborRows(
  headers: string[],
  rows: Record<string, string>[],
  firstRowNumber: number,
  period: { startDate: string | null; endDate: string | null },
): ParsedLaborFile {
  const map = mapLaborHeaders(headers);
  const fileWarnings: string[] = [];
  const errors: ParsedLaborFile["errors"] = [];
  const entries: LaborEntryDraft[] = [];

  if (!map.employee && !(map.first_name || map.last_name)) {
    return { entries, errors: [{ row: firstRowNumber - 1, errors: ["No employee name column was found. Name it Employee, Name or Team Member."] }], warnings: fileWarnings, startDate: null, endDate: null };
  }
  const hasHours = map.total_hours || map.regular_hours || map.overtime_hours || map.overtime_hours_2 || (map.clock_in && map.clock_out);
  const hasPay = map.total_pay || map.regular_pay || map.overtime_pay || map.other_pay || map.hourly_rate;
  if (!hasHours && !hasPay) {
    return { entries, errors: [{ row: firstRowNumber - 1, errors: ["No hours or pay columns were found. Include Hours, Rate or Gross Pay."] }], warnings: fileWarnings, startDate: null, endDate: null };
  }

  let lastDate: string | null = null;
  let lastEmployee: string | null = null;
  let skippedSubtotals = 0;
  // Payroll summaries (e.g. QU POS) print one "Total" row per employee, then one unnamed row per job
  // with that job's rate and hours. The Total row is the entry; the job rows only name the job.
  const jobCell = (row: Record<string, string>) => (map.job ? (row[map.job] ?? "").trim() : "");
  const perEmployeeTotals = rows.some((r) => (r[map.employee ?? ""] ?? "").trim() && /^total$/i.test(jobCell(r)));
  const jobsByEntry = new Map<LaborEntryDraft, string[]>();
  let reportTotalPay: Decimal | null = null;
  rows.forEach((row, i) => {
    const sourceRow = firstRowNumber + i;
    const get = (f: LaborField) => (map[f] ? (row[map[f]!] ?? "").trim() : "");
    let name = get("employee");
    if (!name && (map.first_name || map.last_name)) name = [get("first_name"), get("last_name")].filter(Boolean).join(" ");
    // Some exports print the name once and leave it blank on the employee's later shifts.
    const anyValue = LABOR_FIELDS.some((f) => f !== "employee" && get(f));
    if (!name && !anyValue) return;
    if (TOTAL_ROW.test(name) || (!name && TOTAL_ROW.test(Object.values(row).join(" ").trim()))) {
      if (get("total_pay")) reportTotalPay = parseAmount(get("total_pay"));
      return;
    }
    if (perEmployeeTotals && !name) {
      const last = entries[entries.length - 1];
      if (last && get("job")) jobsByEntry.set(last, [...(jobsByEntry.get(last) ?? []), get("job")]);
      return;
    }
    const valueFields: LaborField[] = ["regular_hours", "overtime_hours", "overtime_hours_2", "total_hours", "clock_in", "regular_pay", "overtime_pay", "other_pay", "total_pay", "hourly_rate"];
    const hasValues = valueFields.some((f) => get(f));
    if (name && !hasValues) {
      // A heading line naming the employee whose shifts follow.
      lastEmployee = name;
      return;
    }
    if (!name) {
      // A blank name is a later shift of the same person only when the row has its own date or punch;
      // otherwise it is a per-employee subtotal and would count twice.
      const ownDate = get("date") || get("start_date") || get("clock_in");
      if (lastEmployee && ownDate) name = lastEmployee;
      else {
        if (hasValues) skippedSubtotals++;
        return;
      }
    }
    lastEmployee = name;

    const rowErrors: string[] = [];
    const warnings: string[] = [];
    const amount = (f: LaborField, label: string) => {
      const raw = get(f);
      if (!raw) return null;
      const v = parseAmount(raw);
      if (v === null) rowErrors.push(`${label} "${raw}" is not a number.`);
      return v;
    };

    // Dates
    let start: string | null = null;
    let end: string | null = null;
    const dateRaw = get("date");
    if (dateRaw) {
      start = normalizeDate(dateRaw) ?? parseClock(dateRaw)?.date ?? null;
      if (!start) rowErrors.push(`Date "${dateRaw}" is not a date.`);
      end = start;
    } else if (get("start_date") || get("end_date")) {
      start = get("start_date") ? normalizeDate(get("start_date")) : null;
      end = get("end_date") ? normalizeDate(get("end_date")) : start;
      if (get("start_date") && !start) rowErrors.push(`Start date "${get("start_date")}" is not a date.`);
      if (get("end_date") && !end) rowErrors.push(`End date "${get("end_date")}" is not a date.`);
      if (!start && end) start = period.startDate && period.startDate <= end ? period.startDate : end;
    } else if (get("clock_in") && parseClock(get("clock_in"))?.date) {
      start = end = parseClock(get("clock_in"))!.date;
    } else if (period.startDate && period.endDate) {
      start = period.startDate;
      end = period.endDate;
    } else if (lastDate) {
      start = end = lastDate;
    }
    if (!start || !end) {
      if (!rowErrors.length) rowErrors.push("No date. Add a date column, or enter the pay period dates when you upload.");
    } else if (end < start) rowErrors.push("The end date is before the start date.");
    if (start && start === end) lastDate = start;

    // Hours
    const breakMin = amount("break_minutes", "Break minutes");
    let regular = amount("regular_hours", "Regular hours");
    let overtime = amount("overtime_hours", "Overtime hours");
    const overtime2 = amount("overtime_hours_2", "Weekly overtime");
    if (overtime2 !== null) overtime = (overtime ?? ZERO).plus(overtime2);
    let total = amount("total_hours", "Hours");
    if (total === null && regular === null && overtime === null && get("clock_in") && get("clock_out")) {
      total = hoursFromClock(get("clock_in"), get("clock_out"), breakMin);
      if (total === null) rowErrors.push(`Could not work out hours from clock in "${get("clock_in")}" and out "${get("clock_out")}".`);
    }
    if (regular === null && total !== null) regular = total.minus(overtime ?? ZERO);
    regular = regular ?? ZERO;
    overtime = overtime ?? ZERO;
    // Exports round each column to 2 decimals, so regular + overtime can be a cent of an hour off
    // the total. Trust the total and take the difference out of regular hours.
    if (total !== null && map.regular_hours && regular.plus(overtime).minus(total).abs().lte("0.02")) regular = total.minus(overtime);
    if (total !== null && !regular.plus(overtime).eq(total) && map.regular_hours && map.total_hours) {
      warnings.push(`Regular ${regular} + overtime ${overtime} hours does not equal total ${total}.`);
    }
    if (regular.lt(0) || overtime.lt(0)) rowErrors.push("Hours cannot be negative.");

    // Pay
    const rate = amount("hourly_rate", "Rate");
    const regPay = amount("regular_pay", "Regular pay");
    const otPay = amount("overtime_pay", "Overtime pay");
    const otherPay = amount("other_pay", "Other pay");
    let totalPay = amount("total_pay", "Total pay");
    const taxes = amount("employer_taxes", "Employer taxes") ?? ZERO;
    if (totalPay === null && (regPay || otPay || otherPay)) {
      totalPay = (regPay ?? ZERO).plus(otPay ?? ZERO).plus(otherPay ?? ZERO);
    }
    if (totalPay === null && rate !== null) {
      totalPay = regular.times(rate).plus(overtime.times(rate).times("1.5")).plus(otherPay ?? ZERO).toDecimalPlaces(2);
      warnings.push(overtime.gt(0) ? "Pay worked out from hours × rate, with overtime at 1.5× (or the regular rate, if No overtime rate is on in Settings)." : "Pay worked out from hours × rate.");
    }

    if (rowErrors.length) {
      errors.push({ row: sourceRow, errors: rowErrors });
      return;
    }
    entries.push({
      sourceRow,
      employeeName: displayName(name),
      jobTitle: perEmployeeTotals || /^total$/i.test(get("job")) ? null : get("job") || null,
      startDate: start!,
      endDate: end!,
      regularHours: regular,
      overtimeHours: overtime,
      hourlyRate: rate,
      totalPay,
      employerTaxes: taxes,
      warnings,
      raw: row,
    });
  });

  // "Last, First" and "First Last" are kept as written; the roster matches names case-insensitively.
  for (const [entry, jobs] of jobsByEntry) entry.jobTitle = [...new Set(jobs)].join(", ").slice(0, 120) || null;
  if (reportTotalPay !== null && entries.length && !errors.length) {
    const parsedPay = entries.reduce((s, e) => s.plus(e.totalPay ?? ZERO), ZERO);
    if (!parsedPay.toDecimalPlaces(2).eq((reportTotalPay as Decimal).toDecimalPlaces(2))) {
      fileWarnings.push(`The file's total pay is ${(reportTotalPay as Decimal).toFixed(2)}, but the rows add up to ${parsedPay.toFixed(2)}.`);
    }
  }
  if (skippedSubtotals) fileWarnings.push(`Skipped ${skippedSubtotals} unnamed subtotal row${skippedSubtotals === 1 ? "" : "s"}.`);
  const noPay = entries.filter((e) => e.totalPay === null).length;
  if (noPay) fileWarnings.push(`${noPay} row${noPay === 1 ? "" : "s"} had no pay or rate in the file. Their pay is worked out from each person's pay rate on the staff list.`);
  const startDate = entries.length ? entries.reduce((m, e) => (e.startDate < m ? e.startDate : m), entries[0].startDate) : null;
  const endDate = entries.length ? entries.reduce((m, e) => (e.endDate > m ? e.endDate : m), entries[0].endDate) : null;
  return { entries, errors, warnings: fileWarnings, startDate, endDate };
}

/**
 * How much of a row's pay from the file is extra pay for overtime: what the overtime hours were
 * paid above the regular rate. Zero when the file doesn't show it (for example, only a total and
 * no rate), so pay is never lowered on a guess.
 */
export function overtimePremium(
  row: Record<string, string>,
  map: ReturnType<typeof mapLaborHeaders>,
  e: { regularHours: Decimal.Value; overtimeHours: Decimal.Value; hourlyRate: Decimal.Value | null; totalPay: Decimal.Value | null },
): Decimal {
  const regular = D(e.regularHours);
  const overtime = D(e.overtimeHours);
  if (e.totalPay === null || overtime.lte(0)) return ZERO;
  const total = D(e.totalPay);
  const amount = (f: LaborField) => (map[f] ? parseAmount((row[map[f]!] ?? "").trim()) : null);
  const near = (a: Decimal, b: Decimal) => a.minus(b).abs().lte("0.05");
  const regPay = amount("regular_pay");
  const otPay = amount("overtime_pay");
  let rate = e.hourlyRate === null ? null : D(e.hourlyRate);
  // Someone with two jobs can have one printed rate but regular pay from both: use what they averaged.
  if (regPay && regular.gt(0) && (rate === null || !near(regular.times(rate), regPay))) rate = regPay.div(regular);
  if (rate === null) return ZERO;
  let premium = ZERO;
  if (otPay) premium = otPay.minus(overtime.times(rate));
  else {
    const at15 = regular.plus(overtime.times("1.5")).times(rate);
    if (near(total, at15) || near(total, at15.plus(amount("other_pay") ?? ZERO))) premium = overtime.times(rate).times("0.5");
  }
  return premium.gt(0) && premium.lte(total) ? premium.toDecimalPlaces(2) : ZERO;
}

export function laborTotals(entries: Pick<LaborEntryDraft, "regularHours" | "overtimeHours" | "totalPay" | "employerTaxes">[]) {
  let hours = ZERO;
  let pay = ZERO;
  let taxes = ZERO;
  for (const e of entries) {
    hours = hours.plus(e.regularHours).plus(e.overtimeHours);
    pay = pay.plus(e.totalPay ?? ZERO);
    taxes = taxes.plus(e.employerTaxes);
  }
  return { hours, pay, taxes };
}

/**
 * Employer payroll taxes on a period's wages: what the labor file says when it includes them,
 * otherwise the store's payroll tax percent. Never both, so taxes aren't counted twice.
 */
export function employerTaxes(pay: Decimal.Value, fromFile: Decimal.Value, payrollTaxPercent: Decimal.Value): Decimal {
  return D(fromFile).gt(0) ? D(fromFile) : D(pay).times(payrollTaxPercent).div(100).toDecimalPlaces(2);
}

export const LABOR_TEMPLATE_CSV =
  "employee,job,date,regular_hours,overtime_hours,hourly_rate,total_pay\n" +
  "Sample Person,Line Cook,2026-12-14,7.5,0,15.00,112.50\n" +
  "Sample Person,Line Cook,2026-12-15,8,0.5,15.00,131.25\n";
