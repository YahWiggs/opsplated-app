import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { memberships, salesPeriods, salesReports } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import {
  addChecklistTasks,
  addLogEntry,
  checklistDay,
  deleteLogEntry,
  endOfDay,
  kitchenAlerts,
  listAvailability,
  loadStarterChecklists,
  logCalibration,
  logEntries,
  orderSheet,
  recentCalibrations,
  removeChecklistTask,
  saveAvailability,
  saveChecklist,
  saveEndOfDay,
  saveHiddenFeatures,
  saveMutedAlerts,
  saveOrderItem,
  saveOrderSheet,
  salesForecast,
  setTaskDone,
  signTempLog,
  tempSignoff,
} from "@/server/services/kitchen";
import { getKitchenSettings, listCheckpoints, locationToday, logReadings, saveCheckpoint, saveTempChecks } from "@/server/services/ops";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { ALERT_KINDS } from "@/domain/ops";
import { STARTER_CHECKLISTS } from "@/domain/checklistTemplates";
import { addDays } from "@/domain/sales/sales";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let cook: LocationContext;
let other: LocationContext;
let today: string;
let ownerId: string;

async function expectAppError(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).code).toBe(code);
    return;
  }
  throw new Error(`Expected AppError ${code}`);
}

beforeAll(async () => {
  ({ db, close } = await freshDb());
  ownerId = await createUser(db, "Owner K");
  const b = await createUser(db, "Owner L");
  const c = await createUser(db, "Cook K");
  const opts = { timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false };
  const orgA = await createOrganizationWithLocation(db, ownerId, { organizationName: "Synthetic Deli", locationName: "Main", ...opts });
  const orgB = await createOrganizationWithLocation(db, b, { organizationName: "Other Tenant", locationName: "Elm", ...opts });
  await db.insert(memberships).values({ userId: c, organizationId: orgA.organization.id, locationId: orgA.location.id, role: "employee" });
  owner = await resolveLocationAccess(db, ownerId, orgA.location.id);
  other = await resolveLocationAccess(db, b, orgB.location.id);
  cook = await resolveLocationAccess(db, c, orgA.location.id);
  ({ today } = await locationToday(db, owner));
});

afterAll(async () => close());

describe("temp checks and times", () => {
  it("lets managers rename checks, change times and use a different number of checks", async () => {
    expect((await getKitchenSettings(db, owner)).checks).toHaveLength(4);
    await expectAppError(saveTempChecks(db, cook, [{ label: "Open", time: "07:00" }], 60), "forbidden");
    await expectAppError(saveTempChecks(db, owner, [{ label: "", time: "07:00" }], 60), "bad_request");
    await expectAppError(saveTempChecks(db, owner, [{ label: "Open", time: "7am" }], 60), "bad_request");
    await saveTempChecks(db, owner, [{ label: "Close", time: "21:00" }, { label: "Open", time: "07:00" }, { label: "", time: "" }, { label: "Mid", time: "13:00" }], 30);
    const s = await getKitchenSettings(db, owner);
    expect(s.checks).toEqual([{ round: 1, label: "Open", time: "07:00" }, { round: 2, label: "Mid", time: "13:00" }, { round: 3, label: "Close", time: "21:00" }]);
    expect(s.lateAfterMinutes).toBe(30);
    expect((await getKitchenSettings(db, other)).checks).toHaveLength(4);
  });

  it("only accepts readings for checks that exist and keeps per-check items", async () => {
    const cooler = await saveCheckpoint(db, cook, null, { name: "Cooler", kind: "cold_hold", minF: "34", maxF: "40", active: true, rounds: [1, 3] });
    const list = await listCheckpoints(db, owner);
    expect(list.find((c) => c.id === cooler)?.rounds).toEqual([1, 3]);
    await expectAppError(logReadings(db, cook, 4, [{ checkpointId: cooler, tempF: "38" }], "CK"), "bad_request");
    await logReadings(db, cook, 3, [{ checkpointId: cooler, tempF: "38" }], "CK");
    // Every check selected is stored as "all checks".
    await saveCheckpoint(db, cook, cooler, { name: "Cooler", kind: "cold_hold", minF: "34", maxF: "40", active: true, rounds: [] });
    expect((await listCheckpoints(db, owner)).find((c) => c.id === cooler)?.rounds).toBeNull();
  });
});

describe("temp log sign-off and calibration", () => {
  it("lets managers sign a day and staff log calibrations", async () => {
    await expectAppError(signTempLog(db, cook, today, "CK", null), "forbidden");
    await expectAppError(signTempLog(db, owner, today, "", null), "bad_request");
    await expectAppError(signTempLog(db, owner, addDays(today, 1), "OK", null), "bad_request");
    await signTempLog(db, owner, today, "OK", "Reviewed");
    await signTempLog(db, owner, today, "OK", "Reviewed again");
    expect((await tempSignoff(db, owner, today))?.note).toBe("Reviewed again");
    expect(await tempSignoff(db, other, today)).toBeNull();

    expect(await logCalibration(db, cook, { thermometer: "Probe 1", method: "ice", readingF: "32.5", initials: "CK" })).toBe(true);
    await expectAppError(logCalibration(db, cook, { thermometer: "Probe 2", method: "ice", readingF: "36", initials: "CK" }), "bad_request");
    expect(await logCalibration(db, cook, { thermometer: "Probe 2", method: "ice", readingF: "36", initials: "CK", correctiveAction: "Recalibrated" })).toBe(false);
    await expectAppError(logCalibration(db, cook, { thermometer: "Probe 3", method: "boiling", readingF: "212" }), "bad_request");
    const cals = await recentCalibrations(db, owner, addDays(today, -6));
    expect(cals.map((c) => [c.thermometer, c.passed])).toEqual([["Probe 2", false], ["Probe 1", true]]);
    expect(await recentCalibrations(db, other, addDays(today, -6))).toHaveLength(0);
  });
});

describe("availability", () => {
  it("replaces a person's week and links the roster by name", async () => {
    const week = (overrides: Record<number, { mode: "any" | "off" | "times"; fromTime?: string; toTime?: string }>) =>
      Array.from({ length: 7 }, (_, d) => ({ weekday: d, ...(overrides[d] ?? { mode: "any" as const }) }));
    await expectAppError(saveAvailability(db, cook, "Sam", week({}).slice(0, 6)), "bad_request");
    await expectAppError(saveAvailability(db, cook, "Sam", week({ 1: { mode: "times" } })), "bad_request");
    await saveAvailability(db, cook, "Sam", week({ 0: { mode: "off" }, 1: { mode: "times", fromTime: "10:00", toTime: "16:00" } }));
    await saveAvailability(db, cook, "sam", week({ 0: { mode: "off" } }));
    const rows = await listAvailability(db, owner);
    expect(rows).toHaveLength(7);
    expect(rows.find((r) => r.weekday === 0)?.unavailable).toBe(true);
    expect(rows.find((r) => r.weekday === 1)?.fromTime).toBeNull();
    expect(await listAvailability(db, other)).toHaveLength(0);
  });
});

describe("order guide", () => {
  it("suggests par minus on hand and saves the order", async () => {
    await expectAppError(saveOrderItem(db, cook, null, { name: "Bread", unit: "case", par: "6", active: true }), "forbidden");
    const bread = await saveOrderItem(db, owner, null, { name: "Bread", vendor: "Bakery Co", unit: "case", par: "6", active: true });
    const cups = await saveOrderItem(db, owner, null, { name: "Cups", vendor: "Paper Co", unit: "sleeve", par: "10", active: true });
    expect(await saveOrderSheet(db, cook, today, [{ itemId: bread, onHand: "2.5", orderQty: "" }, { itemId: cups, onHand: "12", orderQty: "" }])).toBe(2);
    let sheet = await orderSheet(db, owner, today);
    expect(sheet.map((s) => [s.item.name, s.suggested, Number(s.orderQty)])).toEqual([["Bread", "4", 4], ["Cups", "0", 0]]);
    await saveOrderSheet(db, cook, today, [{ itemId: bread, onHand: "2.5", orderQty: "5" }]);
    sheet = await orderSheet(db, owner, today);
    expect(Number(sheet[0].orderQty)).toBe(5);
    await expectAppError(saveOrderSheet(db, other, today, [{ itemId: bread, onHand: "1", orderQty: "" }]), "not_found");
  });
});

describe("sales forecast", () => {
  it("averages the same weekday from approved daily sales", async () => {
    const [report] = await db
      .insert(salesReports)
      .values({ organizationId: owner.organizationId, locationId: owner.locationId, source: "manual", startDate: addDays(today, -14), endDate: addDays(today, -7), status: "approved", createdBy: ownerId })
      .returning();
    await db.insert(salesPeriods).values(
      [
        [addDays(today, -14), "1000"],
        [addDays(today, -7), "1400"],
      ].map(([d, net]) => ({ organizationId: owner.organizationId, locationId: owner.locationId, reportId: report.id, startDate: d, endDate: d, granularity: "daily" as const, netSales: net, active: true })),
    );
    const [f] = await salesForecast(db, owner, today, 1);
    expect(f.forecast?.toString()).toBe("1200");
    expect(Number(f.lastWeek)).toBe(1400);
    expect((await salesForecast(db, other, today, 1))[0].forecast).toBeNull();
  });
});

describe("checklists", () => {
  it("sets up lists and ticks tasks with initials", async () => {
    await expectAppError(saveChecklist(db, cook, null, { name: "Opening", dueTime: "", active: true }), "forbidden");
    const id = await saveChecklist(db, owner, null, { name: "Opening", dueTime: "09:00", active: true, tasks: "- Ovens on\n2. Line set\n\nDrawer counted" });
    expect(await addChecklistTasks(db, owner, id, "Lights on")).toBe(1);
    let [list] = await checklistDay(db, owner, today);
    expect(list.tasks.map((t) => t.task.title)).toEqual(["Ovens on", "Line set", "Drawer counted", "Lights on"]);
    await expectAppError(setTaskDone(db, cook, list.tasks[0].task.id, true, ""), "bad_request");
    await setTaskDone(db, cook, list.tasks[0].task.id, true, "CK");
    await setTaskDone(db, cook, list.tasks[0].task.id, true, "CK");
    await setTaskDone(db, cook, list.tasks[1].task.id, true, "CK");
    await setTaskDone(db, cook, list.tasks[1].task.id, false, null);
    await removeChecklistTask(db, owner, list.tasks[3].task.id);
    [list] = await checklistDay(db, owner, today);
    expect(list.tasks).toHaveLength(3);
    expect(list.doneCount).toBe(1);
    expect(list.tasks[0].done?.initials).toBe("CK");
    expect(await checklistDay(db, other, today)).toHaveLength(0);
    await expectAppError(setTaskDone(db, other, list.tasks[0].task.id, true, "X"), "not_found");
  });
});

describe("starter checklists", () => {
  it("loads lists for every shift and position once, with sections", async () => {
    await expectAppError(loadStarterChecklists(db, cook), "forbidden");
    const n = await loadStarterChecklists(db, owner);
    expect(n).toBe(STARTER_CHECKLISTS.length);
    expect(await loadStarterChecklists(db, owner)).toBe(0);
    const lists = await checklistDay(db, owner, today);
    const closeLine = lists.find((l) => l.list.name === "Close: Line / sandwich")!;
    expect(closeLine.list.shift).toBe("close");
    expect(closeLine.list.position).toBe("line");
    expect(closeLine.tasks[0].task.section).toBe("Food safety");
    await setTaskDone(db, cook, closeLine.tasks[0].task.id, true, "Sam Synthetic");
    const again = (await checklistDay(db, owner, today)).find((l) => l.list.id === closeLine.list.id)!;
    expect(again.tasks[0].done?.initials).toBe("Sam Synthetic");
    expect(await checklistDay(db, other, today)).toHaveLength(0);
    await expectAppError(saveChecklist(db, owner, null, { name: "Bad", shift: "night", active: true }), "bad_request");
  });
});

describe("manager log and end of day", () => {
  it("keeps shift notes and a signed close-out", async () => {
    // Team members don't get the manager log book unless an owner turns it on.
    await expectAppError(addLogEntry(db, cook, { category: "maintenance", body: "x" }), "forbidden");
    await addLogEntry(db, owner, { category: "maintenance", body: "Walk-in gasket torn", initials: "CK" });
    await expectAppError(addLogEntry(db, owner, { category: "nope", body: "x" }), "bad_request");
    const [entry] = await logEntries(db, owner, today, today);
    expect(entry.body).toBe("Walk-in gasket torn");
    expect(await logEntries(db, other, today, today)).toHaveLength(0);

    await expectAppError(saveEndOfDay(db, cook, today, { cashOverShort: "-2.50" }, false), "forbidden");
    await expectAppError(saveEndOfDay(db, owner, today, { cashOverShort: "-2.50" }, true), "bad_request");
    await saveEndOfDay(db, owner, today, { cashOverShort: "-2.50", deposit: "812.40", notes: "Busy lunch" }, false);
    await saveEndOfDay(db, owner, today, { cashOverShort: "-2.50", deposit: "812.40", notes: "Busy lunch", initials: "OK" }, true);
    const d = await endOfDay(db, owner, today);
    expect(Number(d.report?.cashOverShort)).toBe(-2.5);
    expect(d.report?.signedAt).toBeTruthy();
    expect(d.log).toHaveLength(1);
    expect(d.checksTotal).toBe(3);
    expect(d.checklists[0]).toEqual({ name: "Opening", done: 1, total: 3 });
    expect((await endOfDay(db, other, today)).report).toBeNull();

    await expectAppError(deleteLogEntry(db, cook, entry.id), "forbidden");
    await deleteLogEntry(db, owner, entry.id);
    expect(await logEntries(db, owner, today, today)).toHaveLength(0);
  });
});

describe("alerts and settings", () => {
  it("lists what needs attention and respects muted alerts and hidden sections", async () => {
    // 11 PM local: every check today is past due.
    const late = new Date(`${today}T23:00:00-05:00`);
    const kinds = (await kitchenAlerts(db, owner, late)).map((a) => a.kind);
    expect(kinds).toContain("temp_missed");
    expect(kinds).toContain("checklist");
    expect(kinds).toContain("eod");
    expect(kinds).not.toContain("calibration");
    await saveMutedAlerts(db, owner, ALERT_KINDS.map((a) => a.key), ALERT_KINDS.map((a) => a.key).filter((k) => k !== "checklist"));
    await saveHiddenFeatures(db, owner, ["prep", "checklists", "schedule", "requests", "waste", "orders", "forecast", "log", "eod", "budget"]);
    const after = (await kitchenAlerts(db, owner, late)).map((a) => a.kind);
    expect(after).not.toContain("checklist");
    expect(after).not.toContain("temp_missed");
    const s = await getKitchenSettings(db, owner);
    expect([...s.hidden]).toEqual(["temps"]);
    await expectAppError(saveHiddenFeatures(db, cook, []), "forbidden");
    expect((await getKitchenSettings(db, other)).hidden.size).toBe(0);
  });
});
