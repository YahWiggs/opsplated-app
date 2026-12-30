import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { memberships } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { createIngredient } from "@/server/services/inventory";
import { approveItemSales, importItemSalesFile } from "@/server/services/itemSales";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { locationToday, savePrepSettings } from "@/server/services/ops";
import { addPrepSheetItems, createPrepSheet, getPrepSheet, prepSheetExtras, prepSheetItems, prepSheetProgress, removePrepSheetItem, savePrepCounts, savePrepSheetItems, setPrepBakerOff, setPrepMade } from "@/server/services/prepSheets";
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
  ids.unsold = (await createMenuItem(db, owner, { name: "Gift card" })).id;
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

describe("prep sheet", () => {
  it("lists every item with its need, then works out what to make from the counts", async () => {
    await expectAppError(createPrepSheet(db, owner, addDays(today, 2)), "bad_request");
    await createPrepSheet(db, cook, today);
    const sheet = (await getPrepSheet(db, owner, today))!;
    const line = (name: string) => sheet.lines.find((l) => l.name === name)!;
    // Counted at open (default): all of today + 60% of tomorrow, +10% cushion.
    // Turkey: sandwiches 4 oz + melts 8 oz × 3/4 turkey in the salad (6 oz).
    // Today 20×4 + 8×6 = 128 oz = 8 lb; tomorrow 10×4 + 4×6 = 64 oz = 4 lb → (8 + 2.4) × 1.1 = 11.44 → 11.5 lb.
    expect(line("Turkey, sliced").unit).toBe("lb");
    expect(Number(line("Turkey, sliced").need)).toBe(11.5);
    // Buns: (28 + 14 × 0.6) × 1.1 = 40.04 → 41 each.
    expect(Number(line("Sandwich bun").need)).toBe(41);
    expect(line("Sandwich bun").whole).toBe(true);
    // Prep recipe in its yield unit: (4 + 2 × 0.6) × 1.1 = 5.72 → 5.8 lb.
    expect(Number(line("Turkey salad").need)).toBe(5.8);
    expect(line("Turkey salad").groupName).toBe("Meat");
    expect(line("Sandwich bun").groupName).toBe("Bread");
    expect(line("Cookie").groupName).toBe("Desserts");
    expect(line("Mayo").groupName).toBe("Other items");
    // Sections run bread, desserts, meat, then other items.
    const order = [...new Set(sheet.lines.map((l) => l.groupName))];
    expect(order).toEqual(["Bread", "Desserts", "Meat", "Other items"]);
    // Sold as is: (12 + 12 × 0.6) × 1.1 = 21.12 → 22.
    expect(Number(line("Cookie").need)).toBe(22);
    // Menu items with recipes and unsold items are not on the sheet.
    expect(sheet.lines.find((l) => l.name === "Turkey Sandwich")).toBeUndefined();
    expect(sheet.lines.find((l) => l.name === "Gift card")).toBeUndefined();
    expect(sheet.sheet.todayDays).toBe(6);

    // Count two items; the rest stay blank and are skipped.
    await savePrepCounts(db, cook, today, [
      { lineId: line("Turkey, sliced").id, onHand: "4" },
      { lineId: line("Sandwich bun").id, onHand: "50" },
      { lineId: line("Mayo").id, onHand: "" },
    ], "CA");
    const counted = (await getPrepSheet(db, owner, today))!;
    const c = (name: string) => counted.lines.find((l) => l.name === name)!;
    expect(counted.sheet.status).toBe("counted");
    expect(Number(c("Turkey, sliced").toMake)).toBe(7.5);
    expect(Number(c("Sandwich bun").toMake)).toBe(0);
    expect(c("Mayo").toMake).toBeNull();
    expect(await prepSheetProgress(db, owner, today)).toEqual({ created: true, counted: true, toMake: 1, made: 0 });

    await setPrepMade(db, cook, today, [c("Turkey, sliced").id]);
    expect((await prepSheetProgress(db, owner, today)).made).toBe(1);

    // Refreshing with new settings recalculates needs and keeps the counts.
    await savePrepSettings(db, owner, { countAt: "close", coverUntil: "14:00", coverShare: "50", cushionPct: "0" });
    await createPrepSheet(db, cook, today);
    const refreshed = (await getPrepSheet(db, owner, today))!;
    const r = refreshed.lines.find((l) => l.name === "Turkey, sliced")!;
    expect(Number(r.need)).toBe(2); // 4 lb × 50%
    expect(Number(r.onHand)).toBe(4);
    expect(Number(r.toMake)).toBe(0);

    expect(await getPrepSheet(db, other, today)).toBeNull();
    await expectAppError(savePrepCounts(db, other, today, [{ lineId: r.id, onHand: "1" }], null), "not_found");
    await expectAppError(savePrepCounts(db, cook, today, [{ lineId: r.id, onHand: "-1" }], null), "bad_request");

    // Before an everyday list is saved, everything is ticked; counted items are marked.
    const before = await prepSheetItems(db, owner);
    expect(before.saved).toBe(false);
    expect(before.items.every((i) => i.shown)).toBe(true);
    expect(before.items.filter((i) => i.counted).map((i) => i.name)).toEqual(["Sandwich bun", "Turkey, sliced"]);
  });

  it("starts every sheet from the everyday items, with extras for one day only", async () => {
    const tomorrow = addDays(today, 1);
    const names = async (d: string) => (await getPrepSheet(db, owner, d))!.lines.map((l) => l.name);
    const { items } = await prepSheetItems(db, owner);
    const key = (name: string) => items.find((i) => i.name === name)!.key;
    const all = items.map((i) => i.key);

    await expectAppError(savePrepSheetItems(db, cook, all, all), "forbidden");
    await expectAppError(savePrepSheetItems(db, owner, ["nope"], []), "bad_request");
    await expectAppError(savePrepSheetItems(db, owner, all, []), "bad_request");

    // Saving updates today's open sheet: uncounted items drop off, the counted turkey stays for the day.
    const bunLine = (await getPrepSheet(db, owner, today))!.lines.find((l) => l.name === "Sandwich bun")!;
    expect(await savePrepSheetItems(db, owner, all, [key("Sandwich bun"), key("Cookie")])).toBe(2);
    const now = (await getPrepSheet(db, owner, today))!;
    expect(now.lines.map((l) => [l.name, l.added])).toEqual([["Sandwich bun", false], ["Cookie", false], ["Turkey, sliced", true]]);
    expect(now.lines[0].id).toBe(bunLine.id);
    expect(Number(now.lines[0].onHand)).toBe(50);

    // A new day starts with the everyday items only, and a new ingredient doesn't join by itself.
    await createIngredient(db, owner, { name: "Pickles", category: "food", baseUnit: "each" });
    await createPrepSheet(db, cook, tomorrow);
    expect(await names(tomorrow)).toEqual(["Sandwich bun", "Cookie"]);

    // Staff add items for the day, with the usual estimate; other days and the everyday list don't change.
    const extras = await prepSheetExtras(db, cook, tomorrow);
    expect(extras.map((e) => e.name)).toEqual(["Turkey salad", "Turkey, sliced", "Mayo", "Pickles"]);
    const mayo = extras.find((e) => e.name === "Mayo")!.key;
    const salad = extras.find((e) => e.name === "Turkey salad")!.key;
    expect(await addPrepSheetItems(db, cook, tomorrow, [mayo, salad])).toBe(2);
    expect(await addPrepSheetItems(db, cook, tomorrow, [mayo])).toBe(0); // already on it
    expect(await names(tomorrow)).toEqual(["Sandwich bun", "Cookie", "Turkey salad", "Mayo"]);
    expect(await names(today)).not.toContain("Mayo");
    expect((await prepSheetItems(db, owner)).items.filter((i) => i.shown).map((i) => i.name)).toEqual(["Sandwich bun", "Cookie"]);

    // Refreshing keeps added items and gives them the same need.
    const need = async () => (await getPrepSheet(db, owner, tomorrow))!.lines.find((l) => l.name === "Turkey salad")!.need;
    const added = await need();
    expect(Number(added)).toBeGreaterThan(0);
    await createPrepSheet(db, cook, tomorrow);
    expect(await names(tomorrow)).toEqual(["Sandwich bun", "Cookie", "Turkey salad", "Mayo"]);
    expect(await need()).toBe(added);

    // Added items can come back off; everyday ones can't. A blank count for a removed item is ignored.
    const lines = (await getPrepSheet(db, owner, tomorrow))!.lines;
    const line = (n: string) => lines.find((l) => l.name === n)!;
    await expectAppError(removePrepSheetItem(db, cook, tomorrow, line("Cookie").id), "bad_request");
    await removePrepSheetItem(db, cook, tomorrow, line("Mayo").id);
    expect(await names(tomorrow)).toEqual(["Sandwich bun", "Cookie", "Turkey salad"]);
    await savePrepCounts(db, cook, tomorrow, [{ lineId: line("Mayo").id, onHand: "" }, { lineId: line("Cookie").id, onHand: "3" }], null);
    await expectAppError(savePrepCounts(db, cook, tomorrow, [{ lineId: line("Mayo").id, onHand: "2" }], null), "not_found");

    // Items from another restaurant, bad keys and other tenants are refused.
    await expectAppError(addPrepSheetItems(db, cook, tomorrow, [`i:${ids.otherIng}`]), "not_found");
    await expectAppError(addPrepSheetItems(db, cook, tomorrow, ["nope"]), "bad_request");
    await expectAppError(addPrepSheetItems(db, cook, tomorrow, []), "bad_request");
    await expectAppError(addPrepSheetItems(db, other, tomorrow, [mayo]), "not_found");
    await expectAppError(addPrepSheetItems(db, cook, addDays(today, -1), [mayo]), "not_found");
  });

  it("makes extra bread when the baker is off the next day", async () => {
    const tomorrow = addDays(today, 1);
    const line = async (name: string) => (await getPrepSheet(db, owner, tomorrow))!.lines.find((l) => l.name === name)!;
    await createPrepSheet(db, cook, tomorrow);
    const bun = await line("Sandwich bun");
    const others = async () => (await getPrepSheet(db, owner, tomorrow))!.lines.filter((l) => l.groupName !== "Bread").map((l) => [l.name, l.need]);
    const before = await others();
    expect(before.length).toBeGreaterThan(0);
    await savePrepCounts(db, cook, tomorrow, [{ lineId: bun.id, onHand: "4" }], null);
    await setPrepMade(db, cook, tomorrow, [bun.id]);
    await setPrepBakerOff(db, cook, tomorrow, true);
    const more = await line("Sandwich bun");
    expect(Number(more.need)).toBeGreaterThan(Number(bun.need));
    // The count stays, and bread already ticked off has more to make.
    expect(Number(more.onHand)).toBe(4);
    expect(Number(more.toMake)).toBe(Number(more.need) - 4);
    expect(more.made).toBe(false);
    expect(await others()).toEqual(before);
    // Refreshing keeps the choice; turning it off goes back to normal.
    await createPrepSheet(db, cook, tomorrow);
    expect((await line("Sandwich bun")).need).toBe(more.need);
    await setPrepBakerOff(db, cook, tomorrow, false);
    expect((await line("Sandwich bun")).need).toBe(bun.need);
    await expectAppError(setPrepBakerOff(db, cook, addDays(today, -1), true), "not_found");
  });
});
