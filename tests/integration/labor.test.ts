import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { memberships } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { approveLaborReport, deleteLaborReport, getLaborReport, hoursByStaff, importLaborFile, laborSummary, listLaborReports, rejectLaborReport, rereadLaborReport, setStaffRate, tipSplitInputs } from "@/server/services/labor";
import { createOrganizationWithLocation, updateLocationSettings } from "@/server/services/onboarding";
import { approveSalesReport, enterSalesManually, getSalesReport, importSalesFile } from "@/server/services/sales";
import { saveStaffProfile } from "@/server/services/schedule";
import { addStaff, listStaff, setStaffActive } from "@/server/services/staff";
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

  it("reads a QU Labor Summary of shifts: regular, daily and weekly overtime, and pay from staff rates", async () => {
    const file = readFileSync("tests/fixtures/synthetic-qu-labor-summary.csv");
    const r = await importLaborFile(db, storage, owner, { bytes: file, name: "Labor Summary Report.csv" });
    expect([r.startDate, r.endDate]).toEqual(["2026-10-05", "2026-10-11"]);
    // Total Time column: 5.5 + 3.25 + 5.15 + 8.03 + 2.5 + 10.5
    expect(r.totalHours).toBe("34.9300");
    expect(r.totalPay).toBe("0.0000");
    let view = await getLaborReport(db, owner, r.id);
    expect(view.entries).toHaveLength(6);
    expect(view.employees.map((e) => [e.name, e.hours, e.overtime, e.missingPay])).toEqual([
      ["Morgan Example", "2.5", "0", 1],
      ["Quinn Tester", "10.5", "2.5", 1],
      ["Riley Sample", "21.93", "12.24", 4],
    ]);
    // Rounded columns (0.32 + 7.72 = 8.04) are trusted to the Total Time column.
    const riley = view.entries.filter((e) => e.employeeName === "Riley Sample").at(-1)!;
    expect([riley.regularHours, riley.overtimeHours]).toEqual(["0.3100", "7.7200"]);
    expect(r.warnings?.some((w) => /no pay or rate in the file/.test(w))).toBe(true);
    expect(r.warnings?.some((w) => /does not equal/.test(w))).toBe(false);

    // A rate entered on the review screen (by name) adds the person and works out their pay.
    await expectAppError(setStaffRate(db, lead, { name: "Riley Sample" }, "15"), "forbidden");
    await expectAppError(setStaffRate(db, owner, { name: "Riley Sample" }, "-1"), "bad_request");
    await setStaffRate(db, owner, { name: "Riley Sample" }, "15");
    await setStaffRate(db, owner, { name: "Quinn Tester" }, "20.00");
    view = await getLaborReport(db, owner, r.id);
    // Riley: 9.69 regular × 15 + 12.24 OT × 22.50 = 145.35 + 275.40; Quinn: 8 × 20 + 2.5 × 30
    expect(view.employees.map((e) => [e.name, e.pay, e.rate, e.rateSource])).toEqual([
      ["Morgan Example", "0.00", null, null],
      ["Quinn Tester", "235.00", "20.0000", "staff"],
      ["Riley Sample", "420.75", "15.0000", "staff"],
    ]);
    expect(view.report.totalPay).toBe("655.7500");

    // Changing a rate on the staff list updates the report; clearing it removes the worked-out pay.
    const quinn = (await listStaff(db, owner)).find((s) => s.name === "Quinn Tester")!;
    await setStaffRate(db, owner, { staffId: quinn.id }, "");
    view = await getLaborReport(db, owner, r.id);
    expect(view.report.totalPay).toBe("420.7500");
    await setStaffRate(db, owner, { staffId: quinn.id }, "20");

    // Reading the stored file again rebuilds the rows and keeps pay from rates.
    await expectAppError(rereadLaborReport(db, storage, owner, r.id, r.version + 5), "conflict");
    const again = await rereadLaborReport(db, storage, owner, r.id, r.version);
    expect(again.version).toBe(r.version + 1);
    expect(again.totalHours).toBe("34.9300");
    expect(again.totalPay).toBe("655.7500");

    await approveLaborReport(db, owner, r.id, { expectedVersion: again.version });
    const approved = await getLaborReport(db, owner, r.id);
    expect(approved.report.totalPay).toBe("655.7500");
    expect(approved.entries.every((e) => e.staffId)).toBe(true);
    await expectAppError(rereadLaborReport(db, storage, owner, r.id, approved.report.version), "invalid_state");
    // Approved labor still follows rate changes for rows whose pay was worked out.
    await setStaffRate(db, owner, { name: "Morgan Example" }, "12");
    expect((await getLaborReport(db, owner, r.id)).report.totalPay).toBe("685.7500");
  });

  it("No overtime rate: costs overtime at the regular rate in labor already imported, and undoes cleanly", async () => {
    const set = (noOvertimeRate?: boolean) =>
      updateLocationSettings(db, owner, { name: "Main St", timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", foodTargetPercent: "", laborTargetPercent: "", cogsCategories: ["food"], feeAllocation: "separate", reconcileTolerance: "0.02", noOvertimeRate });
    const snapshot = async () => (await listLaborReports(db, owner)).map((r) => [r.id, r.status, r.totalPay, r.totalHours]).sort();
    const total = async (id: string) => (await getLaborReport(db, owner, id)).report.totalPay;
    await expectAppError(updateLocationSettings(db, lead, {}), "forbidden");

    // Pay from the file itself: QU's per-person rows show overtime earnings but no rate.
    const quFile = readFileSync("tests/fixtures/synthetic-qu-payroll-summary.csv");
    const qu = await importLaborFile(db, storage, owner, { bytes: Buffer.concat([quFile, Buffer.from("\n")]), name: "Payroll again.csv" });
    const shifts = (await listLaborReports(db, owner)).find((r) => r.startDate === "2026-10-05")!;
    expect([await total(qu.id), await total(shifts.id)]).toEqual(["1965.0000", "685.7500"]);
    const before = await snapshot();

    await set(true);
    // QU: 10 overtime hours at 15.00 instead of 22.50. Shifts: 12.24 h × 7.50 and 2.5 h × 10 less.
    expect([await total(qu.id), await total(shifts.id)]).toEqual(["1890.0000", "568.9500"]);
    // Nothing is taken out twice, by saving again, by a rate change, or by reading the file again.
    await set(true);
    await set(undefined);
    await setStaffRate(db, owner, { name: "Morgan Example" }, "12");
    expect([await total(qu.id), await total(shifts.id)]).toEqual(["1890.0000", "568.9500"]);
    expect((await rereadLaborReport(db, storage, owner, qu.id, qu.version)).totalPay).toBe("1890.0000");
    // Files imported while it is on follow it too. Hours never change.
    const later = await importLaborFile(db, storage, owner, { bytes: Buffer.concat([quFile, Buffer.from("\n\n")]), name: "Payroll later.csv" });
    expect([later.totalPay, later.totalHours]).toEqual(["1890.0000", "130.0000"]);

    await set(false);
    expect(await total(later.id)).toBe("1965.0000");
    await deleteLaborReport(db, storage, owner, later.id);
    expect(await snapshot()).toEqual(before);
    await deleteLaborReport(db, storage, owner, qu.id);
  });

  it("costs salaried staff their salary for the file's dates, and goes back to the file's pay when they become hourly", async () => {
    const profile = (name: string) => ({ name, jobTitle: "", phone: "", email: "", hireDate: "", minHoursWeek: "", maxHoursWeek: "", maxDaysWeek: "", notes: "" });
    const file = Buffer.from("Employee,Date,Regular Hours,Overtime Hours,Hourly Rate,Total Pay\nGia Manager,12/21/2026,40,10,30.00,1650.00\nGia Manager,12/22/2026,1,0,30.00,30.00\nBo Baker,12/27/2026,10,0,,\nBo Baker,12/21/2026,20,0,,\n");
    const r = await importLaborFile(db, storage, owner, { bytes: file, name: "salaried.csv" });
    const view = () => getLaborReport(db, owner, r.id);
    const pay = async () => Object.fromEntries((await view()).employees.map((e) => [e.name, [e.pay, e.salaried]]));
    await setStaffRate(db, owner, { name: "Gia Manager" }, "30");
    await setStaffRate(db, owner, { name: "Bo Baker" }, "20");
    expect(await pay()).toEqual({ "Gia Manager": ["1680.00", false], "Bo Baker": ["600.00", false] });
    const before = (await view()).entries;
    const ids = Object.fromEntries((await listStaff(db, owner)).map((s) => [s.name, s.id]));

    await saveStaffProfile(db, owner, ids["Gia Manager"], { ...profile("Gia Manager"), payType: "salary", salaryAmount: "1000", salaryPeriod: "week" });
    await saveStaffProfile(db, owner, ids["Bo Baker"], { ...profile("Bo Baker"), payType: "salary", salaryAmount: "40000", salaryPeriod: "year" });
    // Seven days, so one week's salary each. $40,000 a year is $769.23 a week, to the cent across rows.
    expect(await pay()).toEqual({ "Gia Manager": ["1000.00", true], "Bo Baker": ["769.23", true] });
    expect((await view()).report.totalPay).toBe("1769.2300");
    // The same through approval, the overtime setting and someone else's rate change.
    await approveLaborReport(db, owner, r.id, { expectedVersion: r.version });
    await setStaffRate(db, owner, { name: "Morgan Example" }, "12");
    expect((await view()).report.totalPay).toBe("1769.2300");

    // Salaried staff missing from a file are pointed out, not silently left out.
    const october = (await listLaborReports(db, owner)).find((x) => x.startDate === "2026-10-05")!;
    expect((await getLaborReport(db, owner, october.id)).salariedNotInFile).toEqual(["Bo Baker", "Gia Manager"]);
    expect((await view()).salariedNotInFile).toEqual([]);

    for (const [name, rate] of [["Gia Manager", "30"], ["Bo Baker", "20"]]) await saveStaffProfile(db, owner, ids[name], { ...profile(name), payType: "hourly", hourlyRate: rate });
    const money = (rows: typeof before) => rows.map((e) => [e.sourceRow, e.totalPay, e.hourlyRate, e.payFromRate, e.payFromSalary, e.filePay]);
    expect(money((await view()).entries)).toEqual(money(before));
    await deleteLaborReport(db, storage, owner, r.id);
    for (const name of ["Gia Manager", "Bo Baker"]) await setStaffActive(db, owner, ids[name], false);
  });

  it("learns pay rates from files that include them", async () => {
    const staff = await listStaff(db, owner);
    // The time card file (approved earlier) has Rate columns.
    expect(staff.find((s) => s.name === "Alex Sample")?.hourlyRate).toBe("14.0000");
  });

  it("uses a QU Summary By Date file to replace a half-month report, so tips land on the right days", async () => {
    const period = await importSalesFile(db, storage, owner, { bytes: readFileSync("tests/fixtures/synthetic-qu-summary.csv"), name: "summary.csv" }, { refundsIncludedInNet: true });
    await approveSalesReport(db, owner, period.id, { expectedVersion: period.version });
    let est = await tipSplitInputs(db, owner, "2026-11-01", "2026-11-03");
    expect([est.tips, est.tipsEstimated]).toEqual(["140.00", true]); // 3/15 of 700

    const byDate = await importSalesFile(db, storage, owner, { bytes: readFileSync("tests/fixtures/synthetic-qu-summary-by-date.csv"), name: "by-date.csv" }, { refundsIncludedInNet: true });
    const detail = await getSalesReport(db, owner, byDate.id);
    expect(detail.periods.map((p) => [p.startDate, p.granularity, p.tips])).toEqual([
      ["2026-11-01", "daily", "51.5000"],
      ["2026-11-02", "daily", "0.0000"],
      ["2026-11-03", "daily", "88.2500"],
    ]);
    // Same sales, broken into days: never added together. Replacing switches off the whole half-month report.
    expect(detail.conflicts.map((c) => c.kind)).toEqual(["daily_inside_weekly", "daily_inside_weekly", "daily_inside_weekly"]);
    expect(detail.uncoveredAfterReplace).toEqual([{ startDate: "2026-11-04", endDate: "2026-11-15" }]);
    await expectAppError(approveSalesReport(db, owner, byDate.id, { expectedVersion: byDate.version }), "overlap");
    await approveSalesReport(db, owner, byDate.id, { expectedVersion: byDate.version, replaceOverlapping: true });
    est = await tipSplitInputs(db, owner, "2026-11-01", "2026-11-03");
    expect([est.tips, est.tipsEstimated, est.daysWithoutSales]).toEqual(["139.75", false, 0]);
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
