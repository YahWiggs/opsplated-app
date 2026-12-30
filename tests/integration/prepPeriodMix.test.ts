import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { createIngredient } from "@/server/services/inventory";
import { approveItemSales, importItemSalesFile } from "@/server/services/itemSales";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { locationToday } from "@/server/services/ops";
import { createPrepSheet, getPrepSheet } from "@/server/services/prepSheets";
import { createRecipe } from "@/server/services/recipes";
import { approveSalesReport, enterSalesManually } from "@/server/services/sales";
import { dayOfWeek } from "@/domain/calendar";
import { addDays } from "@/domain/sales/sales";
import { createUser, freshDb, MemoryStorage } from "./setup";

// All data in this file is SYNTHETIC.
// The product mix comes as period totals (no business date per line), the way many POS exports do.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let today: string;

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const a = await createUser(db, "Owner A");
  const org = await createOrganizationWithLocation(db, a, {
    organizationName: "Synthetic Deli", locationName: "Main", timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false,
  });
  owner = await resolveLocationAccess(db, a, org.location.id);
  ({ today } = await locationToday(db, owner));

  const bun = (await createIngredient(db, owner, { name: "Sandwich bun", category: "food", baseUnit: "each" })).id;
  await createRecipe(db, owner, {
    name: "Turkey Sandwich", kind: "menu", effectiveFrom: "2020-01-01", yieldQuantity: "1", yieldUnit: "portion",
    lines: [{ ingredientId: bun, quantity: "1", unit: "each" }],
  });

  // Daily sales: today's weekday does $2,000, every other day $1,000.
  const busy = dayOfWeek(today);
  for (let d = addDays(today, -42); d < today; d = addDays(d, 1)) {
    const r = await enterSalesManually(db, owner, {
      startDate: d, endDate: d, netFood: dayOfWeek(d) === busy ? "2000" : "1000", netBeverage: null, netOther: null,
      discounts: null, refunds: null, tax: null, tips: null, giftCardSold: null,
    });
    await approveSalesReport(db, owner, r.id, { expectedVersion: r.version });
  }

  // Three 14-day product mixes, 160 sandwiches each: 2 busy days ($4,000) + 12 others ($12,000).
  for (let start = addDays(today, -42); start < today; start = addDays(start, 14)) {
    const end = addDays(start, 13);
    const rows = ["start_date,end_date,item,quantity,net_sales", `${start},${end},Turkey Sandwich,160,1440.00`];
    const imp = await importItemSalesFile(db, new MemoryStorage(), owner, { bytes: Buffer.from(rows.join("\n")), name: `mix-${start}.csv` });
    await approveItemSales(db, owner, imp.id, { expectedVersion: imp.version });
  }
});

afterAll(async () => close());

describe("prep sheet from period product mix", () => {
  it("spreads period totals over their days by daily sales", async () => {
    await createPrepSheet(db, owner, today);
    const sheet = (await getPrepSheet(db, owner, today))!;
    const bun = sheet.lines.find((l) => l.name === "Sandwich bun")!;
    // Busy day: 160 × 2000/16000 = 20 buns; other days 10.
    expect(Number(bun.todayAvg)).toBe(20);
    expect(Number(bun.tomorrowAvg)).toBe(10);
    // Counted at open: (20 + 10 × 0.6) × 1.1 = 28.6 → 29.
    expect(Number(bun.need)).toBe(29);
    expect(sheet.sheet.todayDays).toBe(6);
  });
});
