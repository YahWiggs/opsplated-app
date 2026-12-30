import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { memberships } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { createIngredient } from "@/server/services/inventory";
import { approveItemSales, importItemSalesFile } from "@/server/services/itemSales";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { locationToday } from "@/server/services/ops";
import { addPrepExtra, createPrepSheet, deletePrepExtra, getPrepSheet, prepExtraNotes, prepExtrasPage, prepItemRuleList, prepRuleNotes, savePrepCounts, savePrepItemRule } from "@/server/services/prepSheets";
import { createMenuItem, createRecipe } from "@/server/services/recipes";
import { assumedShareBy } from "@/domain/inventory/prepEstimate";
import { dayOfWeek } from "@/domain/calendar";
import { addDays } from "@/domain/sales/sales";
import { createUser, freshDb, MemoryStorage } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let cook: LocationContext;
let today: string;
const ids: Record<string, string> = {};
const blank = { cover: "", coverShare: "", packQuantity: "", packUnit: "", packLabel: "", maxNeed: "", minNeed: "", minNeedWeekend: "", cushionPct: "", fixedNeed: "", shelfLifeHours: "" };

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
  const c = await createUser(db, "Cook A");
  const org = await createOrganizationWithLocation(db, a, { organizationName: "Synthetic Deli", locationName: "Main", timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false });
  await db.insert(memberships).values({ userId: c, organizationId: org.organization.id, locationId: org.location.id, role: "employee" });
  owner = await resolveLocationAccess(db, a, org.location.id);
  cook = await resolveLocationAccess(db, c, org.location.id);
  ({ today } = await locationToday(db, owner));

  ids.bun = (await createIngredient(db, owner, { name: "Sandwich bun", category: "food", baseUnit: "each" })).id;
  ids.soup = (await createIngredient(db, owner, { name: "Soup broccoli cheddar", category: "food", baseUnit: "g", displayUnit: "lb", densityGPerMl: "1.05" })).id;
  await createRecipe(db, owner, {
    name: "Bowl of soup", kind: "menu", effectiveFrom: "2020-01-01", yieldQuantity: "1", yieldUnit: "portion",
    lines: [{ ingredientId: ids.soup, quantity: "8", unit: "oz" }, { ingredientId: ids.bun, quantity: "1", unit: "each" }],
  });
  ids.cookie = (await createMenuItem(db, owner, { name: "Cookie" })).id;

  const busy = dayOfWeek(today);
  const next = (busy + 1) % 7;
  const rows = ["business_date,item,quantity,net_sales,prepared_voids"];
  for (let d = addDays(today, -42); d < today; d = addDays(d, 1)) {
    const dow = dayOfWeek(d);
    const bowls = dow === busy ? 20 : dow === next ? 10 : 5;
    rows.push(`${d},Bowl of soup,${bowls},${bowls * 5}.00,0`, `${d},Cookie,12,24.00,0`);
  }
  const imp = await importItemSalesFile(db, new MemoryStorage(), owner, { bytes: Buffer.from(rows.join("\n")), name: "mix.csv" });
  await approveItemSales(db, owner, imp.id, { expectedVersion: imp.version });
});

afterAll(async () => close());

describe("prep item rules", () => {
  it("pre-fills the share of the day from the assumed sales curve", () => {
    expect(assumedShareBy("13:00")).toBe(45);
    expect(assumedShareBy("14:00")).toBe(60);
    expect(assumedShareBy("15:00")).toBe(67);
    expect(assumedShareBy("13:30")).toBe(53);
  });

  it("covers part of a day, counts in capped packs, and uses fixed amounts", async () => {
    await createPrepSheet(db, owner, today);
    const before = (await getPrepSheet(db, owner, today))!;
    const soupLine = before.lines.find((l) => l.name === "Soup broccoli cheddar")!;
    // Store default: today 20 bowls × 8 oz = 10 lb, tomorrow 5 lb × 60%, +10% → 14.3 lb.
    expect(Number(soupLine.need)).toBe(14.3);
    expect(Number(before.lines.find((l) => l.name === "Cookie")!.need)).toBe(22);
    await savePrepCounts(db, owner, today, [{ lineId: soupLine.id, onHand: "3" }], null);

    await expectAppError(savePrepItemRule(db, cook, `m:${ids.cookie}`, { ...blank, cover: "13:00" }), "forbidden");
    await expectAppError(savePrepItemRule(db, owner, `m:${ids.cookie}`, { ...blank, cover: "1pm" }), "bad_request");
    await expectAppError(savePrepItemRule(db, owner, `i:${ids.soup}`, { ...blank, packQuantity: "0.5" }), "bad_request");

    // Cookies until 1 PM (share left blank → assumed 45%): 12 × 0.45 × 1.1 = 5.94 → 6.
    await savePrepItemRule(db, owner, `m:${ids.cookie}`, { ...blank, cover: "13:00", shelfLifeHours: "24" });
    // Soup in half-gallon bags for the day, at most 2: 4,536 g × 1.1 / 1,987 g a bag = 2.5 → 3 → 2.
    await savePrepItemRule(db, owner, `i:${ids.soup}`, { ...blank, cover: "day", packQuantity: "0.5", packUnit: "gal", packLabel: "bag", maxNeed: "2", shelfLifeHours: "48" });
    // Buns: always 30.
    await savePrepItemRule(db, owner, `i:${ids.bun}`, { ...blank, fixedNeed: "30" });

    // Saving refreshed today's sheet.
    const sheet = (await getPrepSheet(db, owner, today))!;
    const line = (name: string) => sheet.lines.find((l) => l.name === name)!;
    expect(Number(line("Cookie").need)).toBe(6);
    expect(line("Soup broccoli cheddar").unit).toBe("bag");
    expect(line("Soup broccoli cheddar").whole).toBe(true);
    expect(Number(line("Soup broccoli cheddar").need)).toBe(2);
    // The count was in lb, so it's cleared now that soup is counted in bags.
    expect(line("Soup broccoli cheddar").onHand).toBeNull();
    expect(Number(line("Sandwich bun").need)).toBe(30);

    const notes = await prepRuleNotes(db, owner);
    expect(notes.get(`m:${ids.cookie}`)).toBe("Until 1 PM, then make fresh · 24 hr shelf life");
    expect(notes.get(`i:${ids.soup}`)).toBe("Today only · max 2 · 48 hr shelf life");

    const list = await prepItemRuleList(db, owner);
    const soup = list.find((r) => r.key === `i:${ids.soup}`)!;
    expect(soup).toMatchObject({ unit: "lb", coverUntil: "day", coverShare: "100", packQuantity: "0.5", packUnit: "gal", packLabel: "bag", maxNeed: "2", packProblem: false });
    expect(list.find((r) => r.key === `m:${ids.cookie}`)!.coverShare).toBe("45");

    // Clearing a rule puts the item back on the store settings.
    await savePrepItemRule(db, owner, `i:${ids.bun}`, blank);
    const after = (await getPrepSheet(db, owner, today))!;
    // 20 + 10 × 0.6 = 26 × 1.1 = 28.6 → 29.
    expect(Number(after.lines.find((l) => l.name === "Sandwich bun")!.need)).toBe(29);
    expect((await prepItemRuleList(db, owner)).find((r) => r.key === `i:${ids.bun}`)!.fixedNeed).toBeNull();

    // Minimums: the sheet calls for at least the weekday or weekend minimum, or the estimate if higher.
    const weekend = [0, 6].includes(dayOfWeek(today));
    await expectAppError(savePrepItemRule(db, owner, `i:${ids.bun}`, { ...blank, minNeed: "40", maxNeed: "30" }), "bad_request");
    await savePrepItemRule(db, owner, `i:${ids.bun}`, { ...blank, minNeed: "40", minNeedWeekend: "50" });
    const bunNeed = async () => Number((await getPrepSheet(db, owner, today))!.lines.find((l) => l.name === "Sandwich bun")!.need);
    expect(await bunNeed()).toBe(weekend ? 50 : 40);
    expect((await prepRuleNotes(db, owner)).get(`i:${ids.bun}`)).toBe("at least 40 weekdays, 50 weekends");
    await savePrepItemRule(db, owner, `i:${ids.bun}`, { ...blank, minNeed: "10", minNeedWeekend: "10" });
    expect(await bunNeed()).toBe(29);

    // A cushion for one item replaces the store's 10%: 26 × 1.25 = 32.5 → 33.
    await expectAppError(savePrepItemRule(db, owner, `i:${ids.bun}`, { ...blank, cushionPct: "500" }), "bad_request");
    await savePrepItemRule(db, owner, `i:${ids.bun}`, { ...blank, cushionPct: "25" });
    expect(await bunNeed()).toBe(33);
    expect((await prepRuleNotes(db, owner)).get(`i:${ids.bun}`)).toBe("25% cushion");
  });

  it("adds a catering extra on top of a day's estimate", async () => {
    const tomorrow = addDays(today, 1);
    await expectAppError(addPrepExtra(db, owner, { date: addDays(today, -1), nodeKey: `i:${ids.bun}`, quantity: "50", note: "" }), "bad_request");
    await expectAppError(addPrepExtra(db, owner, { date: tomorrow, nodeKey: `i:${ids.bun}`, quantity: "0", note: "" }), "bad_request");
    await createPrepSheet(db, cook, tomorrow);
    const before = Number((await getPrepSheet(db, owner, tomorrow))!.lines.find((l) => l.name === "Sandwich bun")!.need);
    await addPrepExtra(db, cook, { date: tomorrow, nodeKey: `i:${ids.bun}`, quantity: "50", note: "Catering: Smith" });
    await addPrepExtra(db, cook, { date: addDays(today, 10), nodeKey: `i:${ids.bun}`, quantity: "12", note: "" });
    // Tomorrow's sheet was already made, so it's refreshed with the extra.
    const after = (await getPrepSheet(db, owner, tomorrow))!.lines.find((l) => l.name === "Sandwich bun")!;
    expect(Number(after.need)).toBe(before + 50);
    expect((await prepExtraNotes(db, owner, tomorrow)).get(`i:${ids.bun}`)).toBe("+50 Catering: Smith");
    const page = await prepExtrasPage(db, cook);
    expect(page.extras.map((e) => [e.date, e.quantity])).toEqual([[tomorrow, "50"], [addDays(today, 10), "12"]]);
    await deletePrepExtra(db, cook, page.extras[0].id);
    expect(Number((await getPrepSheet(db, owner, tomorrow))!.lines.find((l) => l.name === "Sandwich bun")!.need)).toBe(before);
  });
});
