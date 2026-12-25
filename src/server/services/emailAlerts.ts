import { randomUUID } from "node:crypto";
import { and, countDistinct, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { emailAlertLog, locations, user } from "@/db/schema";
import { dayOfWeek, localDateTime } from "@/domain/calendar";
import { EmailAlertKind, MAX_ALERT_EMAILS_PER_DAY, MAX_ALERT_PEOPLE } from "@/domain/emailAlerts";
import { clockLabel, minutes, missedChecks } from "@/domain/ops";
import { D, ZERO } from "@/domain/money";
import { costByDay, laborPct, withPayrollTax } from "@/domain/schedule";
import { can, LocationContext, resolveLocationAccess } from "../access";
import { alertEmail, emailEnabled, sendEmail } from "../email";
import { AppError } from "../errors";
import { requireActivePlan } from "./billing";
import { closedDays } from "./closures";
import { checklistDay } from "./kitchen";
import { dueCheckpoints, getKitchenSettings, locationToday, readingsForDate } from "./ops";
import { scheduleWeekData } from "./schedule";

/**
 * Email alerts, run by the jobs timer every few minutes. Each alert is emailed once per business
 * day (labor: once per week), and everything found in one run goes out as one email per person.
 *
 * Password resets use the same email account, so alerts stop at EMAIL_ALERTS_DAILY_MAX emails in
 * any 24 hours, across all stores, which leaves the rest of the plan's daily limit for them.
 */

const DEFAULT_DAILY_MAX = 50;
/** Give people a little time past a checklist's due time before emailing about it. */
const CHECKLIST_GRACE = 30;
/** A checklist with no due time counts as unfinished this long after the store closes. */
const AFTER_CLOSE = 60;
const LABOR_FROM = 9 * 60;

interface Found {
  kind: EmailAlertKind;
  /** Unique for the location and `date`. */
  key: string;
  date: string;
  text: string;
  /** Page to open, under /l/<locationId>/. */
  path: string;
}

type Location = typeof locations.$inferSelect;

async function findAlerts(db: Db, ctx: LocationContext, loc: Location, now: Date): Promise<Found[]> {
  const on = new Set(loc.emailAlerts);
  const { today, weekStart } = await locationToday(db, ctx, now);
  const local = localDateTime(now, loc.timezone);
  const nowMin = minutes(local.time) + (local.date === today ? 0 : 24 * 60);
  const closed = (await closedDays(db, ctx, today, today)).has(today);
  const kitchen = await getKitchenSettings(db, ctx);
  const out: Found[] = [];

  if (on.has("temp_missed") && !closed && !kitchen.hidden.has("temps")) {
    const readings = await readingsForDate(db, ctx, today);
    const items = await dueCheckpoints(db, ctx, today, readings);
    const logged = readings.map(({ r }) => ({ checkpointId: r.checkpointId, round: r.round }));
    for (const c of missedChecks(kitchen.checks, items, logged, nowMin, kitchen.lateAfterMinutes)) {
      out.push({ kind: "temp_missed", key: `temp:${c.round}`, date: today, text: `The ${c.label} temp check (${clockLabel(c.time)}) isn't done.`, path: `kitchen/temps?check=${c.round}` });
    }
  }

  if (on.has("checklist") && !closed && !kitchen.hidden.has("checklists")) {
    const hours = loc.storeHours?.[dayOfWeek(today)];
    const closeAt = hours?.open && hours.close ? minutes(hours.close) + (hours.close <= hours.open ? 24 * 60 : 0) : null;
    for (const l of await checklistDay(db, ctx, today)) {
      const lateAt = l.list.dueTime ? minutes(l.list.dueTime) + CHECKLIST_GRACE : closeAt === null ? null : closeAt + AFTER_CLOSE;
      const left = l.tasks.length - l.doneCount;
      if (lateAt === null || nowMin < lateAt || left <= 0) continue;
      const due = l.list.dueTime ? ` It was due at ${clockLabel(l.list.dueTime)}.` : "";
      out.push({ kind: "checklist", key: `checklist:${l.list.id}`, date: today, text: `The ${l.list.name} checklist has ${left} task${left === 1 ? "" : "s"} left.${due}`, path: "kitchen/checklists" });
    }
  }

  if (on.has("labor") && can(ctx, "labor:read") && nowMin >= LABOR_FROM) {
    const week = await scheduleWeekData(db, ctx, weekStart);
    const target = week.settings.laborTargetPct ?? loc.laborTargetPercent;
    const sales = week.forecast.map((f) => (f.actual !== null ? D(f.actual) : f.forecast));
    // Without sales for every day, the percent would read too high.
    if (target && sales.length === 7 && sales.every((s) => s !== null)) {
      const cost = [...costByDay(week.shifts, withPayrollTax(week.roster, week.settings.payrollTaxPercent), week.settings.overtimeAfter, week.settings.overtimeRate).values()].reduce((t, d) => t.plus(d.cost), ZERO);
      const pct = laborPct(cost, sales.reduce((t, s) => t!.plus(s!), ZERO));
      if (pct && pct.gt(target)) {
        out.push({ kind: "labor", key: "labor", date: weekStart, text: `This week's schedule puts labor at ${pct.toFixed(1)}% of sales. Your target is ${Number(target)}%.`, path: `schedule?week=${weekStart}` });
      }
    }
  }
  return out;
}

/**
 * Reserve these alerts before sending, so two runs at once can't both send them and the limits
 * hold. Returns the ones this run owns, or none when a limit is reached.
 */
async function claim(db: Db, loc: Location, today: string, found: Found[], emails: number, now: Date) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('email_alerts'))`);
    const batchId = randomUUID();
    const none = { batchId, keys: new Set<string>() };
    const recent = await tx
      .selectDistinct({ batchId: emailAlertLog.batchId, emails: emailAlertLog.emails })
      .from(emailAlertLog)
      .where(gt(emailAlertLog.sentAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)));
    const max = Number(process.env.EMAIL_ALERTS_DAILY_MAX || DEFAULT_DAILY_MAX);
    if (recent.reduce((t, r) => t + r.emails, 0) + emails > max) {
      console.warn(`[alerts] daily email limit of ${max} reached`);
      return none;
    }
    const [{ n }] = await tx
      .select({ n: countDistinct(emailAlertLog.batchId) })
      .from(emailAlertLog)
      .where(and(eq(emailAlertLog.locationId, loc.id), eq(emailAlertLog.sentOn, today)));
    if (n >= MAX_ALERT_EMAILS_PER_DAY) return none;
    const rows = await tx
      .insert(emailAlertLog)
      .values(found.map((f) => ({ organizationId: loc.organizationId, locationId: loc.id, alertKey: f.key, businessDate: f.date, sentOn: today, batchId, emails, sentAt: now })))
      .onConflictDoNothing()
      .returning({ key: emailAlertLog.alertKey });
    return { batchId, keys: new Set(rows.map((r) => r.key)) };
  });
}

async function runForLocation(db: Db, loc: Location, origin: string, now: Date): Promise<number> {
  await requireActivePlan(db, loc.organizationId);
  const people = await db.select({ id: user.id, email: user.email }).from(user).where(inArray(user.id, loc.emailAlertUsers));
  const to: { email: string; ctx: LocationContext }[] = [];
  for (const p of people) {
    // Someone taken off the team, or no longer running the kitchen, stops getting alerts.
    const ctx = await resolveLocationAccess(db, p.id, loc.id).catch((e) => {
      if (e instanceof AppError && e.code === "not_found") return null;
      throw e;
    });
    if (ctx && can(ctx, "ops:manage")) to.push({ email: p.email, ctx });
  }
  const recipients = to.slice(0, MAX_ALERT_PEOPLE);
  if (!recipients.length) return 0;
  // Labor numbers only go to people who can see them in the app.
  const viewer = recipients.find((r) => can(r.ctx, "labor:read")) ?? recipients[0];
  const all = await findAlerts(db, viewer.ctx, loc, now);
  if (!all.length) return 0;

  const sent = await db
    .select({ key: emailAlertLog.alertKey, date: emailAlertLog.businessDate })
    .from(emailAlertLog)
    .where(and(eq(emailAlertLog.locationId, loc.id), inArray(emailAlertLog.businessDate, [...new Set(all.map((f) => f.date))])));
  const fresh = all.filter((f) => !sent.some((s) => s.key === f.key && s.date === f.date));
  const sees = (r: (typeof recipients)[number], f: Found) => f.kind !== "labor" || can(r.ctx, "labor:read");
  const emails = recipients.filter((r) => fresh.some((f) => sees(r, f))).length;
  if (!fresh.length || !emails) return 0;

  const { today } = await locationToday(db, viewer.ctx, now);
  const { batchId, keys } = await claim(db, loc, today, fresh, emails, now);
  const mine = fresh.filter((f) => keys.has(f.key));
  let delivered = 0;
  let tried = 0;
  for (const r of recipients) {
    const lines = mine.filter((f) => sees(r, f)).map((f) => ({ text: f.text, href: `${origin}/l/${loc.id}/${f.path}` }));
    if (!lines.length) continue;
    tried++;
    try {
      await sendEmail(alertEmail(r.email, loc.name, lines, `${origin}/l/${loc.id}/settings`));
      delivered++;
    } catch (e) {
      console.error(`[alerts] location ${loc.id}`, e);
    }
  }
  // Nobody got it, so let the next run try again.
  if (tried && !delivered) await db.delete(emailAlertLog).where(eq(emailAlertLog.batchId, batchId));
  return delivered;
}

/** Check every store with email alerts on and send what's new. `origin` is the site's address, for links. */
export async function runEmailAlerts(db: Db, origin: string, now = new Date()): Promise<number> {
  if (!emailEnabled()) return 0;
  const locs = await db
    .select()
    .from(locations)
    .where(and(isNull(locations.deletedAt), sql`cardinality(${locations.emailAlerts}) > 0`, sql`cardinality(${locations.emailAlertUsers}) > 0`));
  let sent = 0;
  for (const loc of locs) {
    try {
      sent += await runForLocation(db, loc, origin, now);
    } catch (e) {
      if (e instanceof AppError && e.code === "payment_required") continue;
      console.error(`[alerts] location ${loc.id}`, e);
    }
  }
  return sent;
}
