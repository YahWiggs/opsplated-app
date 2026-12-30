import { describe, expect, it } from "vitest";
import { virtualInventory, countVariance } from "../costEngine";
import { D } from "../money";
import { replay, scopedValue, totalCount, valueCount, LedgerEvent } from "../inventory/ledger";
import { costUsage, explodeRecipe, findCycle, RecipeBook, theoreticalUsageFromSales, versionOn } from "../inventory/recipes";
import { costPerBase, fromBase, packBaseQuantity, parsePackSize, toBase } from "../inventory/units";

// SYNTHETIC: all quantities and prices below are made up for tests.

const LB = "453.59237";

describe("unit conversions", () => {
  const ham = { baseUnit: "g" as const };
  const milk = { baseUnit: "ml" as const, densityGPerMl: "1.03" };
  const egg = { baseUnit: "each" as const, eachWeightG: "50" };

  it("converts within a dimension exactly", () => {
    expect(toBase(1, "lb", ham)).toEqual({ ok: true, value: D(LB) });
    expect(toBase(16, "oz", ham).ok && (toBase(16, "oz", ham) as { value: ReturnType<typeof D> }).value.toFixed(5)).toBe("453.59237");
    const gal = toBase(1, "gal", milk);
    expect(gal.ok && gal.value.toFixed(6)).toBe("3785.411784");
    expect(toBase(4, "qt", milk)).toEqual(toBase(1, "gal", milk));
    const dz = toBase(2, "dozen", egg);
    expect(dz.ok && dz.value.toNumber()).toBe(24);
  });

  it("accepts common spellings", () => {
    expect(toBase(2, "LBS", ham)).toEqual(toBase(2, "lb", ham));
    expect(toBase(2, "#", ham)).toEqual(toBase(2, "lb", ham));
    expect(toBase(3, "ea", egg)).toEqual(toBase(3, "each", egg));
  });

  it("never converts mass to volume without a density", () => {
    const r = toBase(1, "cup", ham);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/density/);
    const ok = toBase(1000, "g", milk);
    expect(ok.ok && ok.value.toFixed(4)).toBe("970.8738");
  });

  it("converts count to weight only with a weight per each", () => {
    expect(toBase(1, "each", ham).ok).toBe(false);
    const eggs = toBase(1, "kg", egg);
    expect(eggs.ok && eggs.value.toNumber()).toBe(20);
  });

  it("uses ingredient custom units first", () => {
    const bread = { baseUnit: "each" as const, customUnits: { case: 12, loaf: 1 } };
    const r = toBase(3, "Case", bread);
    expect(r.ok && r.value.toNumber()).toBe(36);
    expect(toBase(1, "bunch", bread).ok).toBe(false);
  });

  it("converts back to display units", () => {
    const r = fromBase(D(LB).times(38), "lb", ham);
    expect(r.ok && r.value.toFixed(2)).toBe("38.00");
  });
});

describe("pack sizes", () => {
  const cases: [string, string, string, string, boolean][] = [
    ["2/6 LB", "2", "6", "lb", false],
    ["4/1 gal", "4", "1", "gal", false],
    ["50#", "1", "50", "lb", false],
    ["1/50#", "1", "50", "lb", false],
    ["12 CT", "1", "12", "each", false],
    ["24/12 oz", "24", "12", "oz", false],
    ["2x5lb", "2", "5", "lb", false],
    ["5 GAL", "1", "5", "gal", false],
    ["6/#10", "6", "1", "#10 can", false],
    ["10-12 lb", "1", "11", "lb", true],
    ["4/1 GA", "4", "1", "gal", false],
    ["4/3 LT", "4", "3", "l", false],
    ["500/5.5 GM", "500", "5.5", "g", false],
  ];
  it.each(cases)("parses %s", (raw, count, size, unit, cw) => {
    const p = parsePackSize(raw)!;
    expect(p.packCount.toString()).toBe(count);
    expect(p.size.toString()).toBe(size);
    expect(p.unit).toBe(unit);
    expect(p.catchWeight).toBe(cw);
  });
  it("rejects non-pack text", () => {
    expect(parsePackSize("")).toBeNull();
    expect(parsePackSize("FRESH")).toBeNull();
  });
  it("computes base quantity per case and normalized cost", () => {
    const p = parsePackSize("2/6 LB")!;
    const q = packBaseQuantity(p, { baseUnit: "g" });
    expect(q.ok && q.value.toFixed(5)).toBe(D(LB).times(12).toFixed(5));
    // $58.40 per case of 12 lb → $4.8667/lb
    const perG = costPerBase("58.40", (q as { value: ReturnType<typeof D> }).value)!;
    expect(perG.times(LB).toFixed(4)).toBe("4.8667");
    // A pack change (2/5 LB) changes the normalized cost, not the case price comparison.
    const q2 = packBaseQuantity(parsePackSize("2/5 LB")!, { baseUnit: "g" });
    expect(costPerBase("58.40", (q2 as { value: ReturnType<typeof D> }).value)!.times(LB).toFixed(2)).toBe("5.84");
    expect(costPerBase("10", 0)).toBeNull();
  });
  it("needs a custom unit for cans", () => {
    expect(packBaseQuantity(parsePackSize("6/#10")!, { baseUnit: "ml" }).ok).toBe(false);
    const r = packBaseQuantity(parsePackSize("6/#10")!, { baseUnit: "ml", customUnits: { "#10 can": 3000 } });
    expect(r.ok && r.value.toNumber()).toBe(18000);
  });
});

describe("recipes", () => {
  const book: RecipeBook = {
    ingredients: new Map([
      ["flour", { baseUnit: "g" as const, name: "Flour" }],
      ["water", { baseUnit: "ml" as const, name: "Water" }],
      ["ham", { baseUnit: "g" as const, name: "Ham" }],
      ["onion", { baseUnit: "g" as const, name: "Onion" }],
      ["bacon", { baseUnit: "g" as const, name: "Bacon" }],
    ]),
    versions: [
      // Bread: 1000 g flour + 700 ml water → 10 loaves
      { recipeId: "bread", version: 1, effectiveFrom: "2026-01-01", yieldQuantity: 10, yieldUnit: "each", lines: [
        { ingredientId: "flour", quantity: 1000, unit: "g" },
        { ingredientId: "water", quantity: 700, unit: "ml" },
      ] },
      // Sandwich v1: 0.25 loaf + 4 oz ham + 50 g onion at 80% yield
      { recipeId: "sandwich", version: 1, effectiveFrom: "2026-01-01", yieldQuantity: 1, yieldUnit: "portion", lines: [
        { subRecipeId: "bread", quantity: "0.25", unit: "each" },
        { ingredientId: "ham", quantity: 4, unit: "oz" },
        { ingredientId: "onion", quantity: 40, unit: "g", trimYield: "0.8" },
      ] },
      // Sandwich v2 from Dec 10: 5 oz ham
      { recipeId: "sandwich", version: 2, effectiveFrom: "2026-12-10", yieldQuantity: 1, yieldUnit: "portion", lines: [
        { subRecipeId: "bread", quantity: "0.25", unit: "each" },
        { ingredientId: "ham", quantity: 5, unit: "oz" },
        { ingredientId: "onion", quantity: 40, unit: "g", trimYield: "0.8" },
      ] },
    ],
  };

  it("picks the version in effect on the date", () => {
    expect(versionOn(book, "sandwich", "2026-12-09")?.version).toBe(1);
    expect(versionOn(book, "sandwich", "2026-12-10")?.version).toBe(2);
    expect(versionOn(book, "sandwich", "2025-12-31")).toBeNull();
  });

  it("explodes sub-recipes into raw ingredients with yield and trim", () => {
    const r = explodeRecipe(book, "sandwich", "2026-12-09");
    expect(r.errors).toEqual([]);
    expect(r.usage.get("flour")!.toFixed(2)).toBe("25.00");
    expect(r.usage.get("water")!.toFixed(2)).toBe("17.50");
    expect(r.usage.get("ham")!.toFixed(4)).toBe(D("28.349523125").times(4).toFixed(4));
    expect(r.usage.get("onion")!.toFixed(2)).toBe("50.00");
  });

  it("detects cycles before saving", () => {
    expect(findCycle(book, "bread", [{ subRecipeId: "sandwich", quantity: 1, unit: "portion" }])).toEqual(["bread", "sandwich", "bread"]);
    expect(findCycle(book, "sandwich", [{ subRecipeId: "bread", quantity: 1, unit: "each" }])).toBeNull();
  });

  it("computes theoretical usage across a version boundary, with prepared voids and modifiers", () => {
    const menu = new Map([["m-sand", { id: "m-sand", recipeId: "sandwich" }], ["m-soup", { id: "m-soup", recipeId: null }]]);
    const mods = new Map([["add-bacon", { id: "add-bacon", lines: [{ ingredientId: "bacon", quantity: 30, unit: "g" }] }]]);
    const r = theoreticalUsageFromSales(
      [
        { businessDate: "2026-12-09", menuItemId: "m-sand", rawName: "Ham Sand", quantity: 10, preparedVoids: 1 },
        { businessDate: "2026-12-10", menuItemId: "m-sand", rawName: "Ham Sand", quantity: 10 },
        { businessDate: "2026-12-10", menuItemId: null, modifierId: "add-bacon", rawName: "+Bacon", quantity: 4 },
        { businessDate: "2026-12-10", menuItemId: "m-soup", rawName: "Soup", quantity: 5 },
        { businessDate: "2026-12-10", menuItemId: null, rawName: "Mystery", quantity: 4 },
      ],
      book,
      menu,
      mods,
    );
    const oz = D("28.349523125");
    expect(r.usage.get("ham")!.toFixed(4)).toBe(oz.times(4 * 11 + 5 * 10).toFixed(4));
    expect(r.usage.get("bacon")!.toNumber()).toBe(120);
    expect(r.coverage.mappedQty.toNumber()).toBe(21);
    expect(r.coverage.totalQty.toNumber()).toBe(30);
    expect(r.coverage.percent!.toFixed(1)).toBe("70.0");
    expect(r.unmappedNames).toEqual(["Mystery"]);
    expect(r.noRecipeItems).toEqual(["Soup"]);
    expect(r.complete).toBe(false);
  });

  it("costs usage and lists ingredients without a cost", () => {
    const usage = new Map([["a", D(100)], ["b", D(5)]]);
    const r = costUsage(usage, new Map([["a", "0.02"]]));
    expect(r.value.toFixed(2)).toBe("2.00");
    expect(r.missingCost).toEqual(["b"]);
    expect(r.complete).toBe(false);
  });
});

describe("counts and ledger replay", () => {
  const ham = { baseUnit: "g" as const };
  const lb = (n: number) => D(LB).times(n);

  it("tells a missing count from an explicit zero", () => {
    expect(totalCount({}, ham)).toEqual({ status: "missing" });
    expect(totalCount({ partialQuantity: "" }, ham)).toEqual({ status: "missing" });
    const zero = totalCount({ cases: 0 }, ham);
    expect(zero.status === "counted" && zero.quantity.isZero()).toBe(true);
  });

  it("adds unopened cases and a tared partial weight", () => {
    const r = totalCount({ cases: 2, caseSizeBase: lb(12), partialQuantity: "7.5", partialUnit: "lb", tare: "0.5" }, ham);
    expect(r.status === "counted" && r.quantity.div(LB).toFixed(2)).toBe("31.00");
    expect(totalCount({ cases: 1 }, ham).status).toBe("error");
    expect(totalCount({ partialQuantity: 1, partialUnit: "lb", tare: 2 }, ham).status).toBe("error");
  });

  it("replays the spec ham example and finds the −3 lb variance", () => {
    const events: LedgerEvent[] = [
      { kind: "count", ingredientId: "ham", at: "2026-12-06T23:00:00Z", quantity: lb(50) },
      { kind: "movement", ingredientId: "ham", at: "2026-12-08T10:00:00Z", type: "receipt", quantity: lb(100), unitCost: D("4.8").div(LB) },
      { kind: "movement", ingredientId: "ham", at: "2026-12-10T15:00:00Z", type: "waste", quantity: lb(-2) },
    ];
    const s = replay(events, "2026-12-13T23:00:00Z").get("ham")!;
    expect(s.quantity.div(LB).toFixed(2)).toBe("148.00");
    const expected = virtualInventory({ lastVerifiedQuantity: 50, received: 100, theoreticalUsage: 110, waste: 2 });
    expect(expected.expectedQuantity!.toString()).toBe("38");
    expect(countVariance(35, 38, "4.8").quantity.toString()).toBe("-3");
  });

  it("uses moving weighted-average cost and keeps it across counts", () => {
    const events: LedgerEvent[] = [
      { kind: "movement", ingredientId: "x", at: "2026-12-01T00:00:00Z", type: "receipt", quantity: 10, unitCost: 2 },
      { kind: "movement", ingredientId: "x", at: "2026-12-02T00:00:00Z", type: "receipt", quantity: 30, unitCost: 4 },
      { kind: "count", ingredientId: "x", at: "2026-12-03T00:00:00Z", quantity: 5 },
    ];
    const s = replay(events).get("x")!;
    expect(s.unitCost!.toFixed(2)).toBe("3.50");
    expect(s.quantity.toNumber()).toBe(5);
    expect(s.verified).toBe(true);
  });

  it("counts include movements at the same instant, and later events do not change an earlier state", () => {
    const at = "2026-12-05T23:00:00Z";
    const events: LedgerEvent[] = [
      { kind: "count", ingredientId: "x", at, quantity: 7 },
      { kind: "movement", ingredientId: "x", at, type: "receipt", quantity: 3, unitCost: 1 },
      { kind: "movement", ingredientId: "x", at: "2026-12-06T09:00:00Z", type: "receipt", quantity: 2, unitCost: 1 },
    ];
    expect(replay(events, at).get("x")!.quantity.toNumber()).toBe(7);
    expect(replay(events).get("x")!.quantity.toNumber()).toBe(9);
  });

  it("replays a back-dated reversal deterministically", () => {
    const base: LedgerEvent[] = [
      { kind: "movement", ingredientId: "x", at: "2026-12-01T00:00:00Z", type: "receipt", quantity: 10, unitCost: 2 },
      { kind: "movement", ingredientId: "x", at: "2026-12-04T00:00:00Z", type: "receipt", quantity: 10, unitCost: 4 },
    ];
    const withReversal: LedgerEvent[] = [...base, { kind: "movement", ingredientId: "x", at: "2026-12-01T00:00:00Z", type: "reversal", quantity: -10 }];
    const a = replay(withReversal);
    const b = replay([...withReversal].reverse());
    expect(a.get("x")!.quantity.toString()).toBe(b.get("x")!.quantity.toString());
    expect(a.get("x")!.quantity.toNumber()).toBe(10);
  });

  it("removes a reversed receipt's price from the average cost", () => {
    const events: LedgerEvent[] = [
      { kind: "count", ingredientId: "x", at: "2026-12-01T00:00:00Z", quantity: 10 },
      { kind: "movement", ingredientId: "x", at: "2026-12-02T00:00:00Z", type: "receipt", quantity: 10, unitCost: 2 },
      { kind: "movement", ingredientId: "x", at: "2026-12-03T00:00:00Z", type: "receipt", quantity: 10, unitCost: 5, seq: "a" },
      { kind: "movement", ingredientId: "x", at: "2026-12-03T00:00:00Z", type: "reversal", quantity: -10, unitCost: 5, seq: "b" },
      { kind: "movement", ingredientId: "x", at: "2026-12-03T00:00:00Z", type: "receipt", quantity: 10, unitCost: 3, seq: "c" },
    ];
    const s = replay(events).get("x")!;
    expect(s.quantity.toNumber()).toBe(30);
    // 20 on hand at $2 average, plus 10 at $3 → $2.3333
    expect(s.unitCost!.toFixed(4)).toBe("2.3333");
  });

  it("values a count by category and refuses to treat gaps as zero", () => {
    const v = valueCount([
      { ingredientId: "a", category: "food", quantity: D(10), unitCost: D(2) },
      { ingredientId: "b", category: "beverage", quantity: D(4), unitCost: D("1.5") },
      { ingredientId: "c", category: "food", quantity: null, unitCost: D(1) },
      { ingredientId: "d", category: "food", quantity: D(3), unitCost: null },
      { ingredientId: "e", category: "food", quantity: D(0), unitCost: null },
    ]);
    expect(v.total.toFixed(2)).toBe("26.00");
    expect(v.missingCount).toEqual(["c"]);
    expect(v.missingCost).toEqual(["d"]);
    expect(scopedValue(v.byCategory, ["food"]).toFixed(2)).toBe("20.00");
  });
});

describe("business-day instants", async () => {
  const { closeOfBusiness, receiptInstant, zonedTimeToUtc, businessDate } = await import("../calendar");
  it("converts local wall time to UTC across DST", () => {
    expect(zonedTimeToUtc("2026-07-01", "04:00", "America/New_York").toISOString()).toBe("2026-07-01T08:00:00.000Z");
    expect(zonedTimeToUtc("2026-12-01", "04:00", "America/New_York").toISOString()).toBe("2026-12-01T09:00:00.000Z");
    // DST starts 2026-03-08 in the US: the day is 23 hours long.
    const close = closeOfBusiness("2026-03-07", "America/New_York");
    expect(close.toISOString()).toBe("2026-03-08T07:59:59.999Z");
  });
  it("puts receipts inside their business date and counts at its close", () => {
    const tz = "America/Chicago";
    const r = receiptInstant("2026-12-08", tz);
    const c = closeOfBusiness("2026-12-08", tz);
    expect(businessDate(r, tz)).toBe("2026-12-08");
    expect(businessDate(c, tz)).toBe("2026-12-08");
    expect(r < c).toBe(true);
  });
});
