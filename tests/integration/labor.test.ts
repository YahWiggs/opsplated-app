import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { memberships } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { approveLaborReport, getLaborReport, hoursByStaff, importLaborFile, laborSummary, rejectLaborReport, tipSplitInputs } from "@/server/services/labor";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { approveSalesReport, enterSalesManually } from "@/server/services/sales";
import { addStaff, listStaff } from "@/server/services/staff";
import { createTipPool, deleteTipPool, getTipPool, listTipPools, setTipPoolPaid, tipSummary } from "@/server/services/tips";
import { createUser, freshDb, MemoryStorage } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
const storage = new MemoryStorage();
let owner: LocationContext;
let other: LocationContext;
let lead: LocationContext;
let viewer: LocationContext;

async function expectAppError(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).code).toBe(code);
    return e as AppError;
  }
  throw new Error(`Expected AppError ${code}`);
}

const timecards = readFileSync("tests/fixtures/synthetic-labor-timecards.csv");
const payroll = readFileSync("tests/fixtures/synthetic-payroll-summary.csv");

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const a = await createUser(db, "Owner");
  const b = await createUser(db, "Other");
  const l = await createUser(db, "Lead");
  const v = await createUser(db, "Viewer");
  const orgA = await createOrganizationWithLocation(db, a, { organizationName: "Synthetic Diner Co", locationName: "Main St", timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false });
  const orgB = await createOrganizationWithLocation(db, b, { organizationName: "Other Tenant", locationName: "Elm", timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false });
  await db.insert(memberships).values([
    { userId: l, organizationId: orgA.organization.id, locationId: orgA.location.id, role: "shift_lead" },
    { userId: v, organizationId: orgA.organization.id, locationId: orgA.location.id, role: "viewer" },
  ]);
  owner = await resolveLocationAccess(db, a, orgA.location.id);
  other = await resolveLocationAccess(db, b, orgB.location.id);
  lead = await resolveLocationAccess(db, l, orgA.location.id);
  viewer = await resolveLocationAccess(db, v, orgA.location.id);
});

afterAll(async () => close());

describe("labor import", () => {
  let timecardId: string;

  it("only managers import labor", async () => {
    await expectAppError(importLaborFile(db, storage, lead, { bytes: timecards, name: "labor.csv" }), "forbidden");
    await expectAppError(importLaborFile(db, storage, viewer, { bytes: timecards, name: "labor.csv" }), "forbidden");
  });

  it("imports a time card export into review, skipping the total row", async () => {
    const r = await importLaborFile(db, storage, owner, { bytes: timecards, name: "labor.csv" });
    timecardId = r.id;
    expect(r.status).toBe("needs_review");
    expect([r.startDate, r.endDate]).toEqual(["2026-12-07", "2026-12-10"]);
    expect(r.totalPay).toBe("552.0000");
    expect(r.totalHours).toBe("36.0000");
    const view = await getLaborReport(db, owner, r.id);
    expect(view.entries).toHaveLength(5);
    expect(view.employees.map((e) => [e.name, e.hours, e.pay])).toEqual([
      ["Alex Sample", "14", "196.00"],
      ["Casey Example", "4", "52.00"],
      ["Jordan Test", "18", "304.00"],
    ]);
    await expectAppError(getLaborReport(db, other, r.id), "not_found");
  });

  it("blocks the exact same file twice", async () => {
    await expectAppError(importLaborFile(db, storage, owner, { bytes: timecards, name: "again.csv" }), "duplicate");
  });

  it("approving adds people to the staff list", async () => {
    expect(await listStaff(db, owner)).toHaveLength(0);
    await approveLaborReport(db, owner, timecardId, { expectedVersion: 1 });
    const staff = await listStaff(db, owner);
    expect(staff.map((s) => s.name)).toEqual(["Alex Sample", "Casey Example", "Jordan Test"]);
    const hours = await hoursByStaff(db, owner, "2026-12-07", "2026-12-13");
    expect(hours.get(staff.find((s) => s.name === "Jordan Test")!.id)).toBe("18");
  });

  it("reads a payroll summary with the period above the table, and requires replacing overlapping labor", async () => {
    const r = await importLaborFile(db, storage, owner, { bytes: payroll, name: "payroll.csv" });
    expect([r.startDate, r.endDate]).toEqual(["2026-12-07", "2026-12-13"]);
    expect(r.employerTaxes).toBe("42.2400");
    const view = await getLaborReport(db, owner, r.id);
    expect(view.conflicts).toHaveLength(1);
    await expectAppError(approveLaborReport(db, owner, r.id, { expectedVersion: 1 }), "overlap");
    await approveLaborReport(db, owner, r.id, { expectedVersion: 1, replaceOverlapping: true });
    const old = await getLaborReport(db, owner, timecardId);
    expect(old.report.status).toBe("replaced");
    // Payroll rows span the week, so they are not counted as daily hours inside part of it.
    expect((await hoursByStaff(db, owner, "2026-12-07", "2026-12-08")).size).toBe(0);
    expect((await hoursByStaff(db, owner, "2026-12-07", "2026-12-13")).size).toBe(3);
  });

  it("shows labor % against sales for the same dates, partial when sales are missing", async () => {
    let s = await laborSummary(db, viewer);
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0].laborCost).toBe("594.24");
    expect(s.rows[0].netSales).toBeNull();
    const week = await enterSalesManually(db, owner, { startDate: "2026-12-07", endDate: "2026-12-13", netFood: "2971.20", netBeverage: null, netOther: null, discounts: null, refunds: null, tax: null, tips: "310.00", giftCardSold: null });
    await approveSalesReport(db, owner, week.id, { expectedVersion: 1 });
    s = await laborSummary(db, owner);
    expect(s.rows[0].laborPercent).toBe("20.0");
    expect(s.rows[0].partial).toBe(false);
  });

  it("reads a QU Payroll Summary Report: employee Total rows, job rows, and the Date From/To header", async () => {
    const qu = readFileSync("tests/fixtures/synthetic-qu-payroll-summary.csv");
    const r = await importLaborFile(db, storage, owner, { bytes: qu, name: "Payroll_Summary_Report.csv" });
    expect([r.startDate, r.endDate]).toEqual(["2026-08-17", "2026-09-17"]);
    expect(r.totalPay).toBe("1965.0000");
    expect(r.totalHours).toBe("130.0000");
    const view = await getLaborReport(db, owner, r.id);
    expect(view.entries.map((e) => [e.employeeName, e.jobTitle, e.regularHours, e.overtimeHours])).toEqual([
      ["Alex Sample", "Kitchen", "80.0000", "10.0000"],
      ["Jordan Test", "Cashier, Kitchen", "40.0000", "0.0000"],
    ]);
    expect(r.warnings).toEqual([]);
    await rejectLaborReport(db, owner, r.id);
  });

  it("estimates tips and hours for dates inside longer sales and payroll periods, by days", async () => {
    const full = await tipSplitInputs(db, owner, "2026-12-07", "2026-12-13");
    expect([full.tips, full.tipsEstimated, full.hoursEstimated, full.daysWithoutSales, full.daysWithoutLabor]).toEqual(["310.00", false, false, 0, 0]);
    const part = await tipSplitInputs(db, owner, "2026-12-07", "2026-12-09");
    expect([part.tips, part.tipsEstimated, part.hoursEstimated]).toEqual(["132.86", true, true]);
    const jordan = (await listStaff(db, owner)).find((s) => s.name === "Jordan Test")!;
    expect(part.hours.get(jordan.id)).toBe("7.71");
    const wider = await tipSplitInputs(db, owner, "2026-12-01", "2026-12-13");
    expect([wider.daysWithoutSales, wider.daysWithoutLabor]).toEqual([6, 6]);
  });

  it("rejects bad files with row numbers", async () => {
    const bad = Buffer.from("Employee,Date,Hours,Total Pay\nAlex Sample,13/45/2026,5,70\n");
    const e = await expectAppError(importLaborFile(db, storage, owner, { bytes: bad, name: "bad.csv" }), "bad_request");
    expect((e.details?.rows as { row: number }[])[0].row).toBe(2);
    const noDates = Buffer.from("Employee,Hours,Gross Pay\nAlex Sample,5,70\n");
    await expectAppError(importLaborFile(db, storage, owner, { bytes: noDates, name: "nodates.csv" }), "bad_request");
    const ok = await importLaborFile(db, storage, owner, { bytes: noDates, name: "nodates.csv" }, { startDate: "2026-12-14", endDate: "2026-12-20" });
    expect(ok.endDate).toBe("2026-12-20");
    await rejectLaborReport(db, owner, ok.id);
    await expectAppError(rejectLaborReport(db, owner, ok.id), "invalid_state");
  });
});

describe("tip tracker", () => {
  let ids: Record<string, string>;
  let cateringId: string;

  beforeAll(async () => {
    const staff = await listStaff(db, owner);
    ids = Object.fromEntries(staff.map((s) => [s.name.split(" ")[0], s.id]));
    const sam = await addStaff(db, owner, { name: "Sam Placeholder", jobTitle: "Catering" });
    ids.Sam = sam.id;
    await expectAppError(addStaff(db, owner, { name: "sam placeholder" }), "duplicate");
  });

  it("splits in-store tips by hours to the cent", async () => {
    const pool = await createTipPool(db, owner, {
      kind: "in_store",
      startDate: "2026-12-07",
      endDate: "2026-12-13",
      totalTips: "310.00",
      method: "hours",
      people: [
        { staffId: ids.Alex, hours: "14" },
        { staffId: ids.Jordan, hours: "18" },
        { staffId: ids.Casey, hours: "4" },
      ],
    });
    const view = await getTipPool(db, viewer, pool.id);
    expect(view.shares.map((s) => [s.name, s.amount])).toEqual([
      ["Jordan Test", "155.0000"],
      ["Alex Sample", "120.5600"],
      ["Casey Example", "34.4400"],
    ]);
  });

  it("splits catering tips only among the staff on the order", async () => {
    await expectAppError(createTipPool(db, owner, { kind: "catering", startDate: "2026-12-11", totalTips: "75", method: "even", people: [{ staffId: ids.Sam }] }), "bad_request");
    const pool = await createTipPool(db, owner, { kind: "catering", startDate: "2026-12-11", label: "Order 1042 office lunch", totalTips: "75.00", method: "even", people: [{ staffId: ids.Sam }, { staffId: ids.Jordan }] });
    cateringId = pool.id;
    expect(pool.endDate).toBe("2026-12-11");
    const view = await getTipPool(db, owner, pool.id);
    expect(view.shares.map((s) => s.amount).sort()).toEqual(["37.5000", "37.5000"]);
  });

  it("summarizes tips per person for a date range", async () => {
    const s = await tipSummary(db, owner, { from: "2026-12-07", to: "2026-12-13" });
    expect(s.totals).toEqual({ inStore: "310.00", catering: "75.00", total: "385.00", unpaid: "385.00" });
    const jordan = s.people.find((p) => p.name === "Jordan Test")!;
    expect([jordan.inStore, jordan.catering, jordan.total, jordan.perHour, jordan.cateringOrders]).toEqual(["155.00", "37.50", "192.50", "8.61", 1]);
    expect((await listTipPools(db, owner, { from: "2026-12-01", to: "2026-12-31" })).map((p) => p.people)).toEqual([2, 3]);
  });

  it("guards permissions, tenants and paid pools", async () => {
    await expectAppError(createTipPool(db, lead, { kind: "in_store", startDate: "2026-12-14", totalTips: "10", method: "even", people: [{ staffId: ids.Alex }] }), "forbidden");
    await expectAppError(createTipPool(db, other, { kind: "in_store", startDate: "2026-12-14", totalTips: "10", method: "even", people: [{ staffId: ids.Alex }] }), "bad_request");
    await expectAppError(getTipPool(db, other, cateringId), "not_found");
    await expectAppError(createTipPool(db, owner, { kind: "in_store", startDate: "2026-12-14", totalTips: "10", method: "custom", people: [{ staffId: ids.Alex, amount: "6" }] }), "bad_request");
    await setTipPoolPaid(db, owner, cateringId, true);
    await expectAppError(deleteTipPool(db, owner, cateringId), "invalid_state");
    const s = await tipSummary(db, owner, { from: "2026-12-07", to: "2026-12-13" });
    expect(s.totals.unpaid).toBe("310.00");
    await setTipPoolPaid(db, owner, cateringId, false);
    await deleteTipPool(db, owner, cateringId);
    await expectAppError(getTipPool(db, owner, cateringId), "not_found");
  });
});
