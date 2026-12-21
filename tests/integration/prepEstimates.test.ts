import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { memberships } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { createIngredient } from "@/server/services/inventory";
import { approveItemSales, importItemSalesFile } from "@/server/services/itemSales";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { locationToday, prepChart, savePrepChart, savePrepItem, savePrepSettings } from "@/server/services/ops";
import { createMenuItem, createRecipe } from "@/server/services/recipes";
import { dayOfWeek } from "@/domain/calendar";
import { addDays } from "@/domain/sales/sales";
import { createUser, freshDb, MemoryStorage } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let cook: LocationContext;
let other: LocationContext;
let today: string;
const ids: Record<string, string> = {};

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

const NO_PARS = ["1", "", "", "", "", "", ""];

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const a = await createUser(db, "Owner A");
  const b = await createUser(db, "Owner B");
  const c = await createUser(db, "Cook A");
  const opts = { timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false };
  const orgA = await createOrganizationWithLocation(db, a, { organizationName: "Synthetic Deli", locationName: "Main", ...opts });
  const orgB = await createOrganizationWithLocation(db, b, { organizationName: "Other Tenant", locationName: "Elm", ...opts });
  await db.insert(memberships).values({ userId: c, organizationId: orgA.organization.id, locationId: orgA.location.id, role: "employee" });
  owner = await resolveLocationAccess(db, a, orgA.location.id);
  other = await resolveLocationAccess(db, b, orgB.location.id);
  cook = await resolveLocationAccess(db, c, orgA.location.id);
  ({ today } = await locationToday(db, owner));

  ids.turkey = (await createIngredient(db, owner, { name: "Turkey, sliced", category: "food", baseUnit: "g", displayUnit: "lb" })).id;
  ids.bread = (await createIngredient(db, owner, { name: "Sandwich bun", category: "food", baseUnit: "each" })).id;
  ids.mayo = (await createIngredient(db, owner, { name: "Mayo", category: "food", baseUnit: "g", displayUnit: "lb" })).id;
  ids.salad = (await createRecipe(db, owner, {
    name: "Turkey salad", kind: "prep", effectiveFrom: "2020-01-01", yieldQuantity: "4", yieldUnit: "lb",
    lines: [{ ingredientId: ids.turkey, quantity: "3", unit: "lb" }, { ingredientId: ids.mayo, quantity: "1", unit: "lb" }],
  })).id;
  await createRecipe(db, owner, {
    name: "Turkey Sandwich", kind: "menu", effectiveFrom: "2020-01-01", yieldQuantity: "1", yieldUnit: "portion",
    lines: [{ ingredientId: ids.turkey, quantity: "4", unit: "oz" }, { ingredientId: ids.bread, quantity: "1", unit: "each" }],
  });
  await createRecipe(db, owner, {
    name: "Salad Melt", kind: "menu", effectiveFrom: "2020-01-01", yieldQuantity: "1", yieldUnit: "portion",
    lines: [{ subRecipeId: ids.salad, quantity: "8", unit: "oz" }, { ingredientId: ids.bread, quantity: "1", unit: "each" }],
  });
  ids.cookie = (await createMenuItem(db, owner, { name: "Cookie" })).id;
  ids.otherIng = (await createIngredient(db, other, { name: "Turkey, sliced", category: "food", baseUnit: "g" })).id;

  // Six weeks of daily item sales: busy on today's weekday, slower on tomorrow's, quiet otherwise.
  const busy = dayOfWeek(today);
  const next = (busy + 1) % 7;
  const rows = ["business_date,item,quantity,net_sales,prepared_voids"];
  for (let d = addDays(today, -42); d < today; d = addDays(d, 1)) {
    const dow = dayOfWeek(d);
    const sandwiches = dow === busy ? 20 : dow === next ? 10 : 5;
    const melts = dow === busy ? 8 : dow === next ? 4 : 2;
    rows.push(`${d},Turkey Sandwich,${sandwiches},${sandwiches * 9}.00,0`, `${d},Salad Melt,${melts},${melts * 9}.00,0`, `${d},Cookie,12,24.00,0`);
  }
  const imp = await importItemSalesFile(db, new MemoryStorage(), owner, { bytes: Buffer.from(rows.join("\n")), name: "mix.csv" });
  await approveItemSales(db, owner, imp.id, { expectedVersion: imp.version });
});

afterAll(async () => close());

describe("prep estimates", () => {
  it("estimates need from the last six same weekdays and the recipes", async () => {
    // 1 pan = 2 lb = 32 oz = 8 sandwiches.
    const pan = await savePrepItem(db, owner, null, { name: "Turkey", unit: "pan", station: "Line", shelfLifeDays: "", active: true, pars: NO_PARS, source: `i:${ids.turkey}`, perUnitQuantity: "2", perUnitUnit: "lb" });
    const buns = await savePrepItem(db, owner, null, { name: "Buns", unit: "each", station: "Line", shelfLifeDays: "", active: true, pars: NO_PARS, source: `i:${ids.bread}` });
    const salad = await savePrepItem(db, owner, null, { name: "Turkey salad", unit: "qt-ish", station: "Line", shelfLifeDays: "", active: true, pars: NO_PARS, source: `r:${ids.salad}`, perUnitQuantity: "1", perUnitUnit: "lb" });
    const cookies = await savePrepItem(db, owner, null, { name: "Cookies", unit: "tray", station: "Bake", shelfLifeDays: "", active: true, pars: NO_PARS, source: `m:${ids.cookie}`, perUnitQuantity: "12" });
    const byLb = await savePrepItem(db, owner, null, { name: "Turkey by the pound", unit: "lb", station: "Line", shelfLifeDays: "", active: true, pars: NO_PARS, source: `i:${ids.turkey}` });
    const fixed = await savePrepItem(db, owner, null, { name: "Pickles", unit: "qt", station: "Line", shelfLifeDays: "", active: true, pars: ["3", "", "", "", "", "", ""] });

    const chart = await prepChart(db, owner, today);
    const row = (id: string) => chart.find((c) => c.item.id === id)!;
    // Counted at open (default): all of today + 60% of tomorrow, +10% cushion.
    // Turkey use: sandwiches 4 oz + melts 8 oz × 3/4 turkey in the salad (6 oz).
    // Today: 20×4 + 8×6 = 128 oz = 4 pans. Tomorrow: 10×4 + 4×6 = 64 oz = 2 pans.
    expect(Number(row(pan).par)).toBe(5.8); // (4 + 1.2) × 1.1 = 5.72 → 5.8
    expect(row(pan).parSource).toBe("estimate");
    expect(row(pan).estimate?.today.days).toBe(6);
    // Buns: (28 + 14 × 0.6) × 1.1 = 40.04 → 41 whole.
    expect(Number(row(buns).par)).toBe(41);
    // Salad: today 8 × 0.5 lb = 4 lb, tomorrow 2 lb → (4 + 1.2) × 1.1 = 5.72 → 5.8.
    expect(Number(row(salad).par)).toBe(5.8);
    // Cookies: (1 + 0.6) × 1.1 = 1.76 trays → 2.
    expect(Number(row(cookies).par)).toBe(2);
    // No per-unit amount: the item's own unit (lb) is used. (8 + 4 × 0.6) × 1.1 = 11.44 → 11.5.
    expect(Number(row(byLb).par)).toBe(11.5);
    expect(row(fixed).parSource).toBe("par");
    expect(Number(row(fixed).par)).toBe(3);

    // Counted at close: only tomorrow until 2 pm, no cushion.
    await savePrepSettings(db, owner, { countAt: "close", coverUntil: "14:00", coverShare: "50", cushionPct: "0" });
    const closeChart = await prepChart(db, owner, today);
    expect(Number(closeChart.find((c) => c.item.id === pan)!.par)).toBe(1); // 2 pans × 50%

    // Saving the chart keeps the estimate it was made from.
    await savePrepChart(db, cook, today, [{ prepItemId: pan, onHand: "0.5", prepped: "", done: false }], null);
    const saved = (await prepChart(db, owner, today)).find((c) => c.item.id === pan)!;
    expect(Number(saved.onHand)).toBe(0.5);
    expect(Number(saved.par)).toBe(1);
  });

  it("falls back to the fixed par without history", async () => {
    const id = await savePrepItem(db, owner, null, { name: "Turkey far ahead", unit: "pan", station: "", shelfLifeDays: "", active: true, pars: ["7", "", "", "", "", "", ""], source: `i:${ids.turkey}`, perUnitQuantity: "2", perUnitUnit: "lb" });
    const later = addDays(today, 60);
    const row = (await prepChart(db, owner, later)).find((c) => c.item.id === id)!;
    expect(row.parSource).toBe("par");
    expect(Number(row.par)).toBe(7);
    expect(row.estimate?.today.days).toBe(0);
  });

  it("rejects bad links", async () => {
    const base = { name: "Bad", unit: "pan", station: "", shelfLifeDays: "", active: true, pars: NO_PARS };
    await expectAppError(savePrepItem(db, owner, null, { ...base, source: `i:${ids.turkey}`, perUnitQuantity: "1", perUnitUnit: "cup" }), "bad_request");
    await expectAppError(savePrepItem(db, owner, null, { ...base, source: `i:${ids.otherIng}` }), "not_found");
    await expectAppError(savePrepItem(db, owner, null, { ...base, source: "x:nope" }), "bad_request");
    await expectAppError(savePrepItem(db, owner, null, { ...base, source: `i:${ids.turkey}`, perUnitQuantity: "0", perUnitUnit: "lb" }), "bad_request");
    await expectAppError(savePrepSettings(db, cook, { countAt: "open", coverUntil: "14:00", coverShare: "60", cushionPct: "10" }), "forbidden");
  });
});
