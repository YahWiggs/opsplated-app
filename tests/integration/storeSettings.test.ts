import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { emailAlertLog, kitchenSettings, laborEntries, laborReports, locations, memberships, prepSheetLines, salesEstimates, salesPeriods, salesReports, staffMembers, tempCheckpoints, tempReadings } from "@/db/schema";
import { dayOfWeek, startOfWeek } from "@/domain/calendar";
import { addDays } from "@/domain/sales/sales";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { createIngredient } from "@/server/services/inventory";
import { kitchenAlerts, salesForecast, saveChecklist, setSalesEstimate } from "@/server/services/kitchen";
import { getLaborReport, laborSummary } from "@/server/services/labor";
import { createOrganizationWithLocation, updateLocationSettings } from "@/server/services/onboarding";
import { getKitchenSettings, locationToday, logReadings, readingsForDate, saveCheckpoint } from "@/server/services/ops";
import { overviewKpis } from "@/server/services/overview";
import { createPrepSheet, getPrepSheet, savePrepItemRule } from "@/server/services/prepSheets";
import { purchasingDashboard } from "@/server/services/reports";
import { saveScheduleShift } from "@/server/services/schedule";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC. No email leaves the machine: fetch is replaced.
vi.mock("server-only", () => ({}));

// A Wednesday at 6 PM in New York. Its week runs Mon Dec 21 to Sun Dec 27, with Christmas on Friday.
const TODAY = "2026-12-23";
const NOW = new Date(`${TODAY}T18:00:00-05:00`);
const SITE = "https://opsplated.test";

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let manager: LocationContext;
let run: (now?: Date) => Promise<number>;
let sent: { to: string; subject: string; text: string; html: string }[] = [];
let resendUp = true;

const base = { name: "Main <b>St</b>", timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", foodTargetPercent: "", laborTargetPercent: "25", cogsCategories: ["food"], feeAllocation: "separate", reconcileTolerance: "0.02" };
const save = (extra: Record<string, unknown> = {}, ctx = owner) => updateLocationSettings(db, ctx, { ...base, ...extra });
const open = { open: "10:00", close: "21:00" };
const reset = { storeHours: null, closedHolidays: [], closedDates: [], payrollTaxPercent: "", emailAlerts: [], emailAlertUsers: [], prepCushionPct: "10" };

beforeAll(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubEnv("RESEND_API_KEY", "re_synthetic");
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (!resendUp) return new Response("quota", { status: 429 });
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ id: "email_1" });
  });
  const { runEmailAlerts } = await import("@/server/services/emailAlerts");
  run = (now = NOW) => runEmailAlerts(db, SITE, now);
  ({ db, close } = await freshDb());
  const a = await createUser(db, "Owner");
  const m = await createUser(db, "Manager");
  const org = await createOrganizationWithLocation(db, a, { organizationName: "Synthetic Deli", locationName: "Main", timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false });
  // Runs the kitchen and settings, but can't see labor cost.
  await db.insert(memberships).values({ userId: m, organizationId: org.organization.id, locationId: org.location.id, role: "manager", permissions: ["ops:manage", "settings:manage"] });
  owner = await resolveLocationAccess(db, a, org.location.id);
  manager = await resolveLocationAccess(db, m, org.location.id);

  const scope = { organizationId: owner.organizationId, locationId: owner.locationId };
  const [report] = await db.insert(salesReports).values({ ...scope, createdBy: a, source: "manual", startDate: addDays(TODAY, -56), endDate: addDays(TODAY, -1), status: "approved" }).returning();
  // $1,000 every day for eight weeks, except last Friday, when nothing was uploaded.
  const days = Array.from({ length: 56 }, (_, i) => addDays(TODAY, -56 + i)).filter((d) => d !== "2026-12-18");
  await db.insert(salesPeriods).values(days.map((d) => ({ ...scope, reportId: report.id, startDate: d, endDate: d, granularity: "daily" as const, netSales: "1000", netFoodSales: "1000", active: true })));
});

beforeEach(async () => {
  sent = [];
  resendUp = true;
  await db.delete(emailAlertLog);
  await db.delete(salesEstimates);
  await save(reset);
});

afterAll(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await close();
});

describe("business day end", () => {
  it("refuses a closing time and leaves the setting alone", async () => {
    await expect(save({ businessDayCutoff: "21:00" })).rejects.toThrow(/isn't your closing time/);
    const [loc] = await db.select().from(locations).where(eq(locations.id, owner.locationId));
    expect(loc.businessDayCutoff).toBe("04:00");
    await save({ businessDayCutoff: "05:30" });
  });

  it("shows temps on the day they were taken for a store that already saved a closing time", async () => {
    await db.update(locations).set({ businessDayCutoff: "21:00" }).where(eq(locations.id, owner.locationId));
    const item = await saveCheckpoint(db, owner, null, { name: "Synthetic cooler", kind: "cold_hold", minF: "34", maxF: "40", active: true, rounds: [] });
    await logReadings(db, owner, 1, [{ checkpointId: item, tempF: "38" }], "SO");
    // The clock is at 6 PM; the owner looks at 10:13 PM.
    const { today } = await locationToday(db, owner, new Date(`${TODAY}T22:13:00-05:00`));
    expect(today).toBe(TODAY);
    expect((await readingsForDate(db, owner, today)).map(({ r }) => r.checkpointId)).toEqual([item]);
    await db.delete(tempReadings).where(eq(tempReadings.checkpointId, item));
    await db.delete(tempCheckpoints).where(eq(tempCheckpoints.id, item));
  });
});

describe("closed days", () => {
  const day = async (d: string) => (await salesForecast(db, owner, d, 1))[0];

  it("shows $0 on a closed day unless the manager typed an estimate", async () => {
    expect(Number((await day("2026-12-25")).forecast)).toBe(1000);
    await save({ closedHolidays: ["christmas_day"] });
    expect(await day("2026-12-25")).toMatchObject({ closed: "Christmas Day", managerSet: false });
    expect(Number((await day("2026-12-25")).forecast)).toBe(0);
    expect(Number((await day("2026-12-24")).forecast)).toBe(1000);
    await setSalesEstimate(db, owner, "2026-12-25", "400");
    const typed = await day("2026-12-25");
    expect([Number(typed.forecast), Number(typed.computed), typed.closed]).toEqual([400, 1000, null]);
    await setSalesEstimate(db, owner, "2026-12-25", null);
    expect(Number((await day("2026-12-25")).forecast)).toBe(0);
  });

  it("treats a past day with sales as open", async () => {
    const hours = Array(7).fill(open);
    hours[dayOfWeek("2026-12-20")] = null;
    await save({ storeHours: hours });
    expect(await day("2026-12-20")).toMatchObject({ closed: null, actual: "1000.0000" });
    expect(Number((await day("2026-12-20")).forecast)).toBe(1000);
    expect((await day("2026-12-27")).closed).toBe("Closed Sundays");
  });

  it("doesn't count a closed day as missing sales", async () => {
    const lastWeek = async () => (await purchasingDashboard(db, owner, { now: NOW })).weeks.find((w) => w.start === "2026-12-14")!.missingSalesDates;
    expect(await lastWeek()).toEqual(["2026-12-18"]);
    expect((await overviewKpis(db, owner, { now: NOW })).week.missingSalesDays).toBe(1);
    await save({ closedDates: [{ date: "2026-12-18", name: "Power cut" }] });
    expect(await lastWeek()).toEqual([]);
    expect((await overviewKpis(db, owner, { now: NOW })).week.missingSalesDays).toBe(0);
  });

  it("needs no prep when closed, even with a minimum, and updates open sheets", async () => {
    const bun = (await createIngredient(db, owner, { name: "Bun", category: "food", baseUnit: "each" })).id;
    await savePrepItemRule(db, owner, `i:${bun}`, { cover: "", coverShare: "", packQuantity: "", packUnit: "", packLabel: "", maxNeed: "", minNeed: "40", minNeedWeekend: "40", fixedNeed: "", shelfLifeHours: "" });
    await createPrepSheet(db, owner, TODAY);
    const sheet = async () => (await getPrepSheet(db, owner, TODAY))!;
    expect(Number((await sheet()).lines[0].need)).toBe(40);
    await save({ closedDates: [{ date: TODAY, name: "" }] });
    expect(Number((await sheet()).lines[0].need)).toBe(0);
    await save({ closedDates: [], closedHolidays: ["christmas_eve"] });
    expect((await sheet()).sheet.settings.days).toEqual({ open: true, next: "2026-12-25" });
    expect(Number((await sheet()).lines[0].need)).toBe(40);
    await db.delete(prepSheetLines);
  });

  it("checks what's entered", async () => {
    await expect(save({ storeHours: Array(7).fill(null) })).rejects.toThrow("at least one day");
    await expect(save({ storeHours: [{ open: "10:00", close: "" }, ...Array(6).fill(open)] })).rejects.toThrow("both");
    await expect(save({ closedDates: [{ date: "2026-02-30", name: "" }] })).rejects.toThrow();
    await expect(save({ closedHolidays: ["festivus"] })).rejects.toThrow();
  });
});

describe("prep cushion", () => {
  it("is the same setting as on the prep sheet page", async () => {
    await save({ prepCushionPct: "25" });
    expect((await getKitchenSettings(db, owner)).prep.cushionPct).toBe(25);
    await expect(save({ prepCushionPct: "101" })).rejects.toThrow();
    // Saving other settings leaves it alone.
    await updateLocationSettings(db, owner, base);
    expect((await db.select().from(kitchenSettings))[0].prepCushionPct).toBe(25);
  });
});

describe("payroll tax", () => {
  it("adds to labor cost, keeps taxes from the file, and can be turned back off", async () => {
    const scope = { organizationId: owner.organizationId, locationId: owner.locationId };
    const report = async (start: string, taxes: string) => {
      const [r] = await db.insert(laborReports).values({ ...scope, createdBy: owner.userId, startDate: start, endDate: start, totalHours: "20", totalPay: "200", employerTaxes: taxes, status: "approved" }).returning();
      await db.insert(laborEntries).values({ ...scope, reportId: r.id, employeeName: "Amy", startDate: start, endDate: start, regularHours: "20", overtimeHours: "0", totalPay: "200", employerTaxes: taxes, sourceRow: 1 });
      return r.id;
    };
    const plain = await report("2026-12-21", "0");
    const own = await report("2026-12-14", "30");
    const rows = async () => (await laborSummary(db, owner)).rows.map((r) => [r.laborCost, r.laborPercent]);
    expect(await rows()).toEqual([["200.00", "20.0"], ["230.00", "23.0"]]);
    await save({ payrollTaxPercent: "10" });
    expect(await rows()).toEqual([["220.00", "22.0"], ["230.00", "23.0"]]);
    expect(await getLaborReport(db, owner, plain)).toMatchObject({ taxes: "20.00", laborCost: "220.00", laborPercent: "22.0" });
    expect(await getLaborReport(db, owner, own)).toMatchObject({ taxes: "30.00", laborCost: "230.00" });
    await save({ payrollTaxPercent: "0" });
    expect((await rows())[0]).toEqual(["200.00", "20.0"]);
  });
});

describe("email alerts", () => {
  let checklist: string;
  const everyone = () => [owner.userId, manager.userId];
  const all = ["temp_missed", "checklist", "labor"];

  beforeAll(async () => {
    await saveCheckpoint(db, owner, null, { name: "Walk-in", kind: "cold_hold", active: true });
    checklist = await saveChecklist(db, owner, null, { name: "Opening & <i>line</i>", dueTime: "09:00", active: true, tasks: "Ovens on\nLine set" });
    await saveChecklist(db, owner, null, { name: "Closing", dueTime: "", active: true, tasks: "Mop" });
    await db.insert(staffMembers).values({ organizationId: owner.organizationId, locationId: owner.locationId, name: "Amy", hourlyRate: "100" });
    // 20 hours at $100 is $2,000 of $7,000 in sales: 28.6%, over the 25% target.
    for (const d of ["2026-12-21", "2026-12-22"]) await saveScheduleShift(db, owner, null, { employeeName: "Amy", position: "", shiftDate: d, startTime: "08:00", endTime: "18:00", breakMinutes: 0, notes: "" });
  });

  it("sends nothing until it's turned on, and needs someone to send to", async () => {
    expect(await run()).toBe(0);
    await expect(save({ emailAlerts: all, emailAlertUsers: [] })).rejects.toThrow("Pick who");
    await expect(save({ emailAlerts: all, emailAlertUsers: ["someone-else"] })).rejects.toThrow("Pick who");
    expect(sent).toHaveLength(0);
  });

  it("sends one email per person with everything found, once", async () => {
    await save({ emailAlerts: all, emailAlertUsers: everyone() });
    expect(await run()).toBe(2);
    const [mine, theirs] = [owner, manager].map((c) => sent.find((e) => e.to.startsWith(c.userId))!);
    expect(mine.subject).toMatch(/^Main <b>St<\/b>: \d things need attention$/);
    expect(mine.text).toContain("The Opening & <i>line</i> checklist has 2 tasks left. It was due at 9 AM.");
    expect(mine.text).toContain("temp check");
    expect(mine.text).toContain("labor at 28.6% of sales. Your target is 25%.");
    expect(mine.text).toContain(`${SITE}/l/${owner.locationId}/kitchen/checklists`);
    expect(mine.html).toContain("Opening &amp; &lt;i&gt;line&lt;/i&gt;");
    expect(mine.html).not.toContain("<i>");
    // The manager can't see labor cost in the app, so it's left out of their email too.
    expect(theirs.text).not.toContain("labor at");
    expect(await run()).toBe(0);
    expect(await run(new Date(NOW.getTime() + 5 * 60_000))).toBe(0);
  });

  it("doesn't send twice when two runs overlap", async () => {
    await save({ emailAlerts: ["checklist"], emailAlertUsers: [owner.userId] });
    await Promise.all([run(), run(), run()]);
    expect(sent).toHaveLength(1);
  });

  it("tries again after the email service fails", async () => {
    await save({ emailAlerts: ["checklist"], emailAlertUsers: [owner.userId] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    resendUp = false;
    expect(await run()).toBe(0);
    resendUp = true;
    expect(await run()).toBe(1);
    vi.mocked(console.error).mockRestore();
  });

  it("stays under the limit shared with password resets", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("EMAIL_ALERTS_DAILY_MAX", "1");
    await save({ emailAlerts: ["checklist"], emailAlertUsers: everyone() });
    expect(await run()).toBe(0);
    vi.stubEnv("EMAIL_ALERTS_DAILY_MAX", "2");
    expect(await run()).toBe(2);
    vi.stubEnv("EMAIL_ALERTS_DAILY_MAX", "");
    vi.mocked(console.warn).mockRestore();
  });

  it("uses closing time for checklists without a due time, and stays quiet on closed days", async () => {
    await save({ emailAlerts: ["checklist"], emailAlertUsers: [owner.userId], storeHours: Array(7).fill(open) });
    await run();
    expect(sent[0].text).not.toContain("Closing");
    await run(new Date(`${TODAY}T22:05:00-05:00`));
    expect(sent[1].text).toContain("The Closing checklist has 1 task left.");

    await db.delete(emailAlertLog);
    const hours = Array(7).fill(open);
    hours[dayOfWeek(TODAY)] = null;
    await save({ emailAlerts: ["temp_missed", "checklist"], emailAlertUsers: [owner.userId], storeHours: hours });
    expect(await run()).toBe(0);
    const kinds = (await kitchenAlerts(db, owner, NOW)).map((a) => a.kind);
    expect(kinds).not.toContain("temp_missed");
    expect(kinds).not.toContain("checklist");
    expect(checklist).toBeTruthy();
  });

  it("stops for someone taken off the team", async () => {
    await save({ emailAlerts: ["checklist"], emailAlertUsers: [manager.userId] });
    await db.delete(memberships).where(eq(memberships.userId, manager.userId));
    expect(await run()).toBe(0);
    expect((await db.select().from(locations))[0].emailAlerts).toEqual(["checklist"]);
    expect(startOfWeek(TODAY, 1)).toBe("2026-12-21");
  });
});
