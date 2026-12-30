import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { memberships, staffMembers } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import {
  approvedTimeOff,
  listBudgetItems,
  listCheckpoints,
  listRequests,
  locationToday,
  addCheckpointItems,
  addCheckpoints,
  dueCheckpoints,
  saveTempPicks,
  logReadings,
  moveCheckpoint,
  logWaste,
  prepChart,
  readingsForDate,
  saveBudgetItem,
  saveCheckpoint,
  savePrepChart,
  savePrepItem,
  shiftsForWeek,
  submitRequest,
  wasteBetween,
  withdrawRequest,
} from "@/server/services/ops";
import { copyWeek as copyPreviousWeek, deleteScheduleShift as deleteShift, saveScheduleShift as saveShift } from "@/server/services/schedule";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { lateReadings } from "@/domain/ops";
import { addDays } from "@/domain/sales/sales";
import { decideRequest } from "@/server/services/shiftSwaps";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let cook: LocationContext;
let other: LocationContext;
let today: string;
let week: string;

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
  const a = await createUser(db, "Owner A");
  const b = await createUser(db, "Owner B");
  const c = await createUser(db, "Cook A");
  const opts = { timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false };
  const orgA = await createOrganizationWithLocation(db, a, { organizationName: "Synthetic Grill", locationName: "Main", ...opts });
  const orgB = await createOrganizationWithLocation(db, b, { organizationName: "Other Tenant", locationName: "Elm", ...opts });
  await db.insert(memberships).values({ userId: c, organizationId: orgA.organization.id, locationId: orgA.location.id, role: "employee" });
  owner = await resolveLocationAccess(db, a, orgA.location.id);
  other = await resolveLocationAccess(db, b, orgB.location.id);
  cook = await resolveLocationAccess(db, c, orgA.location.id);
  ({ today, weekStart: week } = await locationToday(db, owner));
});

afterAll(async () => close());

describe("temp logs", () => {
  it("flags out-of-range readings and requires a corrective action", async () => {
    const cooler = await saveCheckpoint(db, owner, null, { name: "Walk-in cooler", kind: "cold_hold", minF: "", maxF: "41", active: true });
    const well = await saveCheckpoint(db, owner, null, { name: "Hot well", kind: "hot_hold", minF: "135", maxF: "", active: true });
    const freezer = await saveCheckpoint(db, cook, null, { name: "Freezer", kind: "freezer", maxF: "0", active: true });
    await moveCheckpoint(db, cook, freezer, "up");
    expect((await listCheckpoints(db, owner)).map((c) => c.name)).toEqual(["Walk-in cooler", "Freezer", "Hot well"]);
    expect(await addCheckpoints(db, cook, "Finish table: Sliced tomatoes\n\nFinish table: Avocado\nWalk-in cooler", "cold_hold")).toBe(2);
    const all = await listCheckpoints(db, owner);
    expect(all.slice(3).map((c) => [c.station, c.name, c.minF, c.maxF])).toEqual([["Finish table", "Sliced tomatoes", "34.0", "40.0"], ["Finish table", "Avocado", "34.0", "40.0"]]);
    for (const c of all.slice(3)) await saveCheckpoint(db, owner, c.id, { name: c.name, kind: c.kind, minF: "34", maxF: "40", active: false });
    await expectAppError(logReadings(db, cook, 1, [{ checkpointId: cooler, tempF: "38" }], ""), "bad_request");
    await expectAppError(logReadings(db, cook, 5, [{ checkpointId: cooler, tempF: "38" }], "AB"), "bad_request");
    await expectAppError(logReadings(db, cook, 1, [{ checkpointId: well, tempF: "120" }], "AB"), "bad_request");
    const r = await logReadings(db, cook, 2, [
      { checkpointId: cooler, tempF: "38" },
      { checkpointId: well, tempF: "120", correctiveAction: "Reheated to 165" },
    ], "AB");
    expect(r.map((x) => x.inRange)).toEqual([true, false]);
    const rows = await readingsForDate(db, owner, today);
    expect(rows).toHaveLength(2);
    expect(rows.every((x) => x.r.round === 2)).toBe(true);
    expect(rows.find((x) => x.name === "Hot well")!.r.correctiveAction).toBe("Reheated to 165");
    expect(await listCheckpoints(db, other)).toHaveLength(0);
    await expectAppError(logReadings(db, other, 1, [{ checkpointId: cooler, tempF: "38" }], "ZZ"), "not_found");
  });

  it("lets a manager enter and fix a past day's temps, keeping who and when", async () => {
    const day = addDays(today, -2);
    const cooler = await saveCheckpoint(db, owner, null, { name: "Past cooler", kind: "cold_hold", minF: "", maxF: "41", active: true });
    const temp = (tempF: string) => [{ checkpointId: cooler, tempF }];
    await expectAppError(logReadings(db, cook, 1, temp("38"), "AB", day), "forbidden");
    await expectAppError(logReadings(db, owner, 1, temp("38"), "AB", addDays(today, 1)), "bad_request");
    await expectAppError(logReadings(db, owner, 1, temp("38"), "AB", "yesterday"), "bad_request");
    await expectAppError(logReadings(db, owner, 1, temp("50"), "AB", day), "bad_request");
    await logReadings(db, owner, 1, temp("38"), "AB", day);
    await logReadings(db, owner, 1, temp("39"), "AB", day);
    const rows = await readingsForDate(db, owner, day);
    expect(rows.map((x) => [x.r.tempF, x.enteredBy, x.r.loggedBy])).toEqual([["39.0", "Owner A", owner.userId], ["38.0", "Owner A", owner.userId]]);
    expect(Date.now() - rows[0].r.createdAt.getTime()).toBeLessThan(60_000);
    const { ids, saves } = lateReadings(rows, "America/New_York", "04:00");
    expect(ids.size).toBe(2);
    expect(saves.map((s) => [s.enteredBy, s.round, s.added, s.changed])).toEqual([["Owner A", 1, 1, []], ["Owner A", 1, 0, [{ name: "Past cooler", from: "38.0", to: "39.0" }]]]);
    await logReadings(db, cook, 1, temp("37"), "AB", today);
    const now = (await readingsForDate(db, owner, today)).filter(({ r }) => r.checkpointId === cooler);
    expect(now).toHaveLength(1);
    expect(lateReadings(now, "America/New_York", "04:00").saves).toEqual([]);
    await saveCheckpoint(db, owner, cooler, { name: "Past cooler", kind: "cold_hold", maxF: "41", active: false });
  });

  it("adds one item per comma-separated name", async () => {
    const before = (await listCheckpoints(db, owner, true)).length;
    const added = async () => (await listCheckpoints(db, owner, true)).slice(before).map((c) => [c.station, c.name, c.minF, c.maxF]);
    const long = "Bacon, chicken, ham, pastrami, roast beef, sliced steak, turkey, banana peppers, olives, red peppers, cheddar cheese, swiss cheese, sausage";
    expect(await addCheckpoints(db, cook, `Prep Line: ${long}\nSoup Wells: Chili, Aujus,`, "cold_hold")).toBe(15);
    expect(await added()).toEqual([
      ...long.split(", ").map((n) => ["Prep Line", n, "34.0", "40.0"]),
      ["Soup Wells", "Chili", "34.0", "40.0"],
      ["Soup Wells", "Aujus", "34.0", "40.0"],
    ]);
    const form = { station: "Soup Wells", kind: "hot_hold", minF: "140", maxF: "", active: true };
    expect(await addCheckpointItems(db, cook, { ...form, name: "chili, Potato, Tomato basil" })).toBe(2);
    expect((await added()).slice(15)).toEqual([["Soup Wells", "Potato", "140.0", null], ["Soup Wells", "Tomato basil", "140.0", null]]);
    expect(await addCheckpointItems(db, cook, { ...form, name: "Broccoli cheese" })).toBe(1);
    await expectAppError(addCheckpointItems(db, cook, { ...form, name: " , " }), "bad_request");
    await expectAppError(addCheckpoints(db, cook, "x".repeat(81), "cold_hold"), "bad_request");
    expect((await added()).length).toBe(18);
    for (const c of (await listCheckpoints(db, owner, true)).slice(before)) await saveCheckpoint(db, owner, c.id, { name: c.name, kind: c.kind, active: false });
  });
});

describe("temp picks", () => {
  it("lets a manager set how many each section temps, and finishes a check on just those", async () => {
    await addCheckpoints(db, owner, "Pizza Line: Mushrooms, Peppers, Marinara, Cheese, Olives", "cold_hold");
    const picked = async (round: number) => (await dueCheckpoints(db, owner, today, await readingsForDate(db, owner, today))).filter((c) => c.station === "Pizza Line" && c.due.includes(round));
    expect(await picked(3)).toHaveLength(3);
    await expectAppError(saveTempPicks(db, cook, [{ station: "Pizza Line", count: 2 }]), "forbidden");
    await expectAppError(saveTempPicks(db, owner, [{ station: "Nowhere", count: 2 }]), "bad_request");
    await expectAppError(saveTempPicks(db, owner, [{ station: "Pizza Line", count: -1 }]), "bad_request");
    await saveTempPicks(db, owner, [{ station: "Pizza Line", count: 2 }]);
    const two = await picked(3);
    expect(two).toHaveLength(2);
    await logReadings(db, cook, 3, two.map((c) => ({ checkpointId: c.id, tempF: "38" })), "AB");
    expect((await picked(3)).map((c) => c.id)).toEqual(two.map((c) => c.id));
    await saveTempPicks(db, owner, [{ station: "Pizza Line", count: 0 }]);
    expect(await picked(3)).toHaveLength(5);
  });
});

describe("schedule and requests", () => {
  it("adds shifts, copies a week and keeps tenants apart", async () => {
    const prev = addDays(week, -7);
    await saveShift(db, owner, null, { employeeName: "Sam", shiftDate: prev, startTime: "10:00", endTime: "18:00", breakMinutes: 30 });
    await saveShift(db, owner, null, { employeeName: "Riley", shiftDate: addDays(prev, 2), startTime: "17:00", endTime: "01:00", breakMinutes: 0 });
    await expectAppError(saveShift(db, cook, null, { employeeName: "Cook", shiftDate: week, startTime: "10:00", endTime: "12:00", breakMinutes: 0 }), "forbidden");
    const [sam] = await db.insert(staffMembers).values({ organizationId: owner.organizationId, locationId: owner.locationId, name: "Sam" }).returning();
    await saveShift(db, owner, null, { employeeName: "sam", shiftDate: addDays(prev, 1), startTime: "09:00", endTime: "13:00", breakMinutes: 0 });
    const linked = (await shiftsForWeek(db, owner, prev)).find((s) => s.employeeName === "sam")!;
    expect(linked.staffMemberId).toBe(sam.id);
    await deleteShift(db, owner, linked.id);
    expect(await copyPreviousWeek(db, owner, week)).toEqual({ shifts: 2, noLogin: [] });
    const shifts = await shiftsForWeek(db, owner, week);
    expect(shifts.map((s) => s.shiftDate)).toEqual([week, addDays(week, 2)]);
    await expectAppError(copyPreviousWeek(db, owner, week), "conflict");
    await expectAppError(deleteShift(db, other, shifts[0].id), "not_found");
    await deleteShift(db, owner, shifts[0].id);
    expect(await shiftsForWeek(db, owner, week)).toHaveLength(1);
  });

  it("lets staff request time off and managers decide", async () => {
    await expectAppError(submitRequest(db, cook, { employeeName: "Cook A", kind: "time_off", startDate: "", endDate: "" }), "bad_request");
    await submitRequest(db, cook, { employeeName: "Cook A", kind: "time_off", startDate: addDays(week, 1), endDate: "" });
    await submitRequest(db, cook, { employeeName: "Cook A", kind: "shift_swap", details: "Swap Friday with Sam" });
    const [swap, off] = await listRequests(db, owner);
    expect(off.endDate).toBe(addDays(week, 1));
    await expectAppError(decideRequest(db, cook, off.id, "approved", null), "forbidden");
    await decideRequest(db, owner, off.id, "approved", "Enjoy");
    await expectAppError(decideRequest(db, owner, off.id, "denied", null), "invalid_state");
    await withdrawRequest(db, cook, swap.id);
    const timeOff = await approvedTimeOff(db, owner, week, addDays(week, 6));
    expect(timeOff.map((t) => t.employeeName)).toEqual(["Cook A"]);
  });
});

describe("waste and prep", () => {
  it("logs waste with optional cost", async () => {
    await logWaste(db, cook, { businessDate: today, item: "Chicken tenders", quantity: "2.5", unit: "lb", reason: "expired", estimatedCost: "8.75" });
    await expectAppError(logWaste(db, cook, { businessDate: addDays(today, 1), item: "Fries", quantity: "1", unit: "lb", reason: "dropped" }), "bad_request");
    await expectAppError(logWaste(db, cook, { businessDate: today, item: "Fries", quantity: "-1", unit: "lb", reason: "dropped" }), "bad_request");
    const rows = await wasteBetween(db, owner, week, today);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].estimatedCost)).toBe(8.75);
  });

  it("builds the prep chart from day pars and saves progress", async () => {
    const id = await savePrepItem(db, owner, null, { name: "Diced onion", unit: "qt", station: "Line", shelfLifeDays: "3", active: true, pars: ["4", "", "", "", "", "8", ""] });
    const chart = await prepChart(db, owner, today);
    const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
    expect(Number(chart[0].par)).toBe(dow >= 5 ? 8 : 4);
    await savePrepChart(db, cook, today, [{ prepItemId: id, onHand: "1", prepped: "", done: true }], "CA");
    const after = await prepChart(db, owner, today);
    expect(after[0].done).toBe(true);
    expect(after[0].initials).toBe("CA");
    expect(await prepChart(db, other, today)).toHaveLength(0);
  });
});

describe("budget", () => {
  it("tracks planned and purchased items, managers only", async () => {
    await expectAppError(saveBudgetItem(db, cook, null, { title: "Fryer", category: "replacement", priority: "soon", status: "planned" }), "forbidden");
    const id = await saveBudgetItem(db, owner, null, { title: "Replace fryer", category: "replacement", priority: "urgent", status: "planned", estimatedCost: "$4,200", targetDate: addDays(today, 30) });
    await saveBudgetItem(db, owner, id, { title: "Replace fryer", category: "replacement", priority: "urgent", status: "purchased", estimatedCost: "4200", actualCost: "3995" });
    const [item] = await listBudgetItems(db, owner);
    expect(item.status).toBe("purchased");
    expect(item.purchasedOn).toBe(today);
    expect(Number(item.actualCost)).toBe(3995);
    expect(await listBudgetItems(db, other)).toHaveLength(0);
  });
});
