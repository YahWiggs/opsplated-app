import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { approveItemSales, importItemSalesFile } from "@/server/services/itemSales";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { overviewKpis, posMenuPrefixes, stripMenuPrefix } from "@/server/services/overview";
import { createMenuItem, ignorePosNames, mapPosName } from "@/server/services/recipes";
import { purchasingDashboard } from "@/server/services/reports";
import { approveSalesReport, getSalesReport, importSalesFile } from "@/server/services/sales";
import { createUser, freshDb, MemoryStorage } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
const storage = new MemoryStorage();
let owner: LocationContext;
// Wed Dec 16 2026, New York. Weeks start Monday, so the last full week is Dec 7–13.
const now = new Date("2026-12-16T15:00:00Z");

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const u = await createUser(db, "Owner");
  const org = await createOrganizationWithLocation(db, u, {
    organizationName: "Synthetic Bakery",
    locationName: "Main",
    timezone: "America/New_York",
    weekStart: 1,
    businessDayCutoff: "04:00",
    includeBeverageInCogs: false,
  });
  owner = await resolveLocationAccess(db, u, org.location.id);

  // Two 15-day POS periods with check counts.
  const body = "start_date,end_date,net_food_sales,net_beverage_sales,check_count\n2026-11-16,2026-11-30,12000.00,0.00,1000\n2026-12-01,2026-12-15,15000.00,1500.00,1650\n";
  const r = await importSalesFile(db, storage, owner, { bytes: Buffer.from(body), name: "periods.csv" }, { refundsIncludedInNet: true });
  await approveSalesReport(db, owner, r.id, { expectedVersion: r.version });
});

afterAll(async () => close());

describe("overview KPIs", () => {
  it("shows the past week from a 15-day report as an estimate, next to year to date", async () => {
    const k = await overviewKpis(db, owner, { now });
    expect(k.week).toMatchObject({ start: "2026-12-07", end: "2026-12-13", isLatestFullWeek: true, estimated: true });
    // 7 of 15 days of Dec 1–15.
    expect(k.week.netSales).toBe("7700.00");
    expect(k.week.netFoodSales).toBe("7000.00");
    expect(k.week.checks).toBe("770");
    expect(k.week.averageCheck).toBe("10.00");
    expect(k.ytd).toMatchObject({ start: "2026-11-16", end: "2026-12-15", netSales: "28500.00", averageCheck: "10.75" });
    // 28,500 over 30 days of sales = 6,650 a week.
    expect(k.ytd!.weeklyNetSales).toBe("6650.00");
    expect(k.hasCheckCounts).toBe(true);
    expect(k.checkTrend[0]).toMatchObject({ start: "2026-12-07", averageCheck: "10.00", estimated: true });
  });

  it("fills weekly purchasing from 15-day reports, marked as estimates", async () => {
    const dash = await purchasingDashboard(db, owner, { weeks: 4, now });
    const w = dash.weeks.find((x) => x.start === "2026-12-07")!;
    expect(w.sales).toBe("7000.00");
    expect(w.missingSalesDates).toEqual([]);
    expect(w.estimatedFromPeriods).toBe(1);
    expect(w.ratio.value).toBe("0.00");
    expect(w.ratio.status).toBe("partial");
    // Nov 30–Dec 6 straddles both periods: 1/15 of Nov + 6/15 of Dec.
    const straddle = dash.weeks.find((x) => x.start === "2026-11-30")!;
    expect(straddle.sales).toBe("6800.00");
    expect(straddle.estimatedFromPeriods).toBe(2);
  });

  it("says which days a weekly re-upload leaves without sales before replacing, then never double counts", async () => {
    const body = "start_date,end_date,net_food_sales,net_beverage_sales,check_count\n2026-12-07,2026-12-13,7200.00,800.00,790\n";
    const r = await importSalesFile(db, storage, owner, { bytes: Buffer.from(body), name: "week.csv" }, { refundsIncludedInNet: true });
    const detail = await getSalesReport(db, owner, r.id);
    expect(detail.conflicts).toHaveLength(1);
    expect(detail.uncoveredAfterReplace).toEqual([
      { startDate: "2026-12-01", endDate: "2026-12-06" },
      { startDate: "2026-12-14", endDate: "2026-12-15" },
    ]);
    await approveSalesReport(db, owner, r.id, { expectedVersion: r.version, replaceOverlapping: true });
    const k = await overviewKpis(db, owner, { now });
    expect(k.week).toMatchObject({ netSales: "8000.00", estimated: false, averageCheck: "10.13", checks: "790" });
    const dash = await purchasingDashboard(db, owner, { weeks: 4, now });
    const straddle = dash.weeks.find((x) => x.start === "2026-11-30")!;
    expect(straddle.missingSalesDates).toHaveLength(6); // Dec 1–6 until those days are uploaded again
    expect(straddle.ratio.value).toBeNull();
  });

  it("falls back to the latest full week with sales when last week isn't uploaded yet", async () => {
    const k = await overviewKpis(db, owner, { now: new Date("2026-12-23T15:00:00Z") });
    expect(k.week.latestFullWeek.start).toBe("2026-12-14");
    expect(k.week).toMatchObject({ isLatestFullWeek: false, start: "2026-12-07" });
  });

  it("ranks the top 5 items by units sold, rolling POS names up to menu items", async () => {
    const rows = [
      "start_date,end_date,item,quantity,net_sales",
      "2026-12-01,2026-12-15,Cinnamon Roll,300,1200.00",
      "2026-12-01,2026-12-15,CINNAMON ROLL LG,90,450.00",
      "2026-12-01,2026-12-15,Latte,350,1400.00",
      "2026-12-01,2026-12-15,Gift Card,900,9000.00",
      "2026-12-01,2026-12-15,Mexican Coke,120,360.00",
      "2026-12-01,2026-12-15,Bottled Water,100,150.00",
      "2026-12-01,2026-12-15,Cookie,80,160.00",
      "2026-12-01,2026-12-15,Muffin,10,30.00",
      // Build lines: rung at $0 or a small add-on price. Never top sellers.
      "2026-12-01,2026-12-15,Lotz2-Pickle,2000,0.00",
      "2026-12-01,2026-12-15,Lotz2-Cheddar Cheese,1500,22.50",
      // Combo upcharge line: not a menu item.
      "2026-12-01,2026-12-15,Meal Deal,5000,20000.00",
    ];
    const imp = await importItemSalesFile(db, storage, owner, { bytes: Buffer.from(rows.join("\n")), name: "pmix.csv" });
    await approveItemSales(db, owner, imp.id, { expectedVersion: imp.version });
    const roll = await createMenuItem(db, owner, { name: "Cinnamon Roll" });
    await createMenuItem(db, owner, { name: "Lotz2-Pickle" }); // bulk-created menu items for build lines happen in real data
    await mapPosName(db, owner, "CINNAMON ROLL LG", { menuItemId: roll.id });
    await ignorePosNames(db, owner, ["Gift Card"]);

    const k = await overviewKpis(db, owner, { now });
    expect(k.topItems.hasItemSales).toBe(true);
    expect(k.topItems.ytd.map((i) => [i.name, i.quantity])).toEqual([
      ["Cinnamon Roll", "390"],
      ["Latte", "350"],
      ["Mexican Coke", "120"],
      ["Bottled Water", "100"],
      ["Cookie", "80"],
    ]);
    expect(k.topItems.weekEstimated).toBe(true);
    expect(k.topItems.week[0]).toMatchObject({ name: "Cinnamon Roll", quantity: "182", linked: true });
  });
});

describe("check count backfill", () => {
  it("fills check counts on QU periods uploaded before they were read, without touching sales", async () => {
    const { salesPeriods } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const { backfillCheckCounts, countPeriodsMissingChecks } = await import("@/server/services/sales");
    const { readFileSync } = await import("node:fs");
    const r = await importSalesFile(db, storage, owner, { bytes: readFileSync("tests/fixtures/synthetic-qu-summary.csv"), name: "qu.csv" }, { refundsIncludedInNet: true });
    await approveSalesReport(db, owner, r.id, { expectedVersion: r.version });
    // Simulate an upload from before check counts were read.
    await db.update(salesPeriods).set({ checkCount: null }).where(eq(salesPeriods.reportId, r.id));
    expect(await countPeriodsMissingChecks(db, owner)).toBe(1);
    expect(await backfillCheckCounts(db, storage, owner)).toEqual({ filled: 1, skipped: 0 });
    const [p] = await db.select().from(salesPeriods).where(eq(salesPeriods.reportId, r.id));
    expect(p).toMatchObject({ checkCount: 1000, netSales: "20000.0000", active: true });
    expect(await countPeriodsMissingChecks(db, owner)).toBe(0);
  });
});

describe("POS menu prefixes", () => {
  it("merges menu versions like Lotz- and Lotz2- only when many names share the prefix", () => {
    const names = [
      ...Array.from({ length: 10 }, (_, i) => `Lotz2-Item ${i}`),
      ...Array.from({ length: 10 }, (_, i) => `Lotz-Item ${i}`),
      "Mac-n-Cheese",
      "Classic Roll",
    ];
    const p = posMenuPrefixes(names);
    expect([...p].sort()).toEqual(["Lotz", "Lotz2"]);
    expect(stripMenuPrefix("Lotz2-Sandwich-Original-Medium", p)).toBe("Sandwich-Original-Medium");
    expect(stripMenuPrefix("Lotz-Sandwich-Original-Medium", p)).toBe("Sandwich-Original-Medium");
    expect(stripMenuPrefix("Mac-n-Cheese", p)).toBe("Mac-n-Cheese");
  });
});
