import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { franchiseTemplates, ingredients, menuItems, recipeBooks, recipes, recipeVersions, vendorProducts, vendors } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { shareAdditionsNow, syncDueTemplates, syncTemplate } from "@/server/services/franchiseSync";
import { appliedVersions, applyTemplate, saveTemplateFile } from "@/server/services/franchiseTemplates";
import { createIngredient, updateIngredient } from "@/server/services/inventory";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { addRecipeVersion, createRecipe } from "@/server/services/recipes";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let source: LocationContext;
let store: LocationContext;
let templateId: string;
const DAY = 24 * 60 * 60 * 1000;

const INGREDIENTS = `ingredient,category,base_unit,density_g_per_ml,each_weight_g,custom_units,item_number,pack
Test bread,food,each,,,,TB-1,12 CT
Test cheese,food,g,,,"{""slice"": ""20""}",TC-1,4/5 LB
`;
const RECIPES = `recipe,kind,effective_from,yield_quantity,yield_unit,item_type,item,quantity,unit,usable_yield
Prep: Toast,prep,2025-01-01,1,each,ingredient,Test bread,1,each,
Test Melt,menu,2025-01-01,1,portion,recipe,Prep: Toast,1,each,
Test Melt,menu,2025-01-01,1,portion,ingredient,Test cheese,2,slice,
`;
const portion = { effectiveFrom: "2026-08-17", yieldQuantity: "1", yieldUnit: "portion" };

async function code(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return (e as AppError).code;
  }
  return "ok";
}

async function newStore(name: string) {
  const u = await createUser(db, name);
  const org = await createOrganizationWithLocation(db, u, { organizationName: `${name} Co`, locationName: "Main", timezone: "America/Chicago", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false });
  return resolveLocationAccess(db, u, org.location.id);
}
const template = async () => (await db.select().from(franchiseTemplates).where(eq(franchiseTemplates.id, templateId)))[0];
const ingredientId = async (ctx: LocationContext, name: string) =>
  (await db.select().from(ingredients).where(and(eq(ingredients.organizationId, ctx.organizationId), eq(ingredients.name, name))))[0].id;
const recipeId = async (ctx: LocationContext, name: string) =>
  (await db.select().from(recipes).where(and(eq(recipes.organizationId, ctx.organizationId), eq(recipes.name, name))))[0]?.id;

beforeAll(async () => {
  ({ db, close } = await freshDb());
  source = await newStore("Source");
  store = await newStore("Other");
  process.env.PLATFORM_ADMIN_USER_IDS = source.userId;
  await saveTemplateFile(db, source.userId, { key: "synthetic", name: "Synthetic Subs" }, INGREDIENTS);
  await saveTemplateFile(db, source.userId, { key: "synthetic", name: "Synthetic Subs" }, RECIPES);
  templateId = (await db.select().from(franchiseTemplates))[0].id;
  await applyTemplate(db, source, "synthetic", "2026-12-01");
  await applyTemplate(db, store, "synthetic", "2026-12-01");
});
afterAll(async () => {
  delete process.env.PLATFORM_ADMIN_USER_IDS;
  await close();
});

describe("weekly franchise set sync", () => {
  it("does nothing for a set with no source store", async () => {
    expect(await syncDueTemplates(db)).toBe(0);
    expect(await code(syncTemplate(db, templateId))).toBe("bad_request");
    expect(await code(shareAdditionsNow(db, source, "synthetic"))).toBe("not_found");
    await db.update(franchiseTemplates).set({ sourceOrganizationId: source.organizationId });
  });

  it("adds new ingredients and recipes, and copies nothing private", async () => {
    const bun = await createIngredient(db, source, { name: "Test GF bun", category: "food", baseUnit: "each", eachWeightG: "90.7", customUnits: { case: "24" }, storageArea: "SECRET-SHELF" });
    const syrup = await createIngredient(db, source, { name: "Test cola, box", category: "beverage", baseUnit: "each", customUnits: { box: "1" } });
    const odd = await createIngredient(db, source, { name: "Test odd pack", category: "food", baseUnit: "g" });
    await createIngredient(db, source, { name: "Test retired", category: "food", baseUnit: "g", active: false });
    const [v] = await db.insert(vendors).values({ organizationId: source.organizationId, name: "SECRET-VENDOR", normalizedName: "secret" }).returning();
    const product = { organizationId: source.organizationId, vendorId: v.id, category: "food" as const, description: "SECRET-DESC" };
    await db.insert(vendorProducts).values([
      { ...product, sku: "GF-9", ingredientId: bun.id, packQuantity: "76.8", packUnit: "oz", baseQuantityPerPack: "24.004888" },
      { ...product, sku: "CO-9", ingredientId: syrup.id, packQuantity: "1", packUnit: "box", baseQuantityPerPack: "1" },
      { ...product, sku: "OD-9", ingredientId: odd.id, packQuantity: "2", packUnit: "lb", baseQuantityPerPack: "5000" },
    ]);
    // A recipe that uses a new prep recipe, and a unit added to an ingredient already in the set.
    const cheese = await ingredientId(source, "Test cheese");
    await updateIngredient(db, source, cheese, { name: "Test cheese", category: "food", baseUnit: "g", customUnits: { slice: "999", scoop: "30" } });
    const prep = await createRecipe(db, source, { name: "Prep: GF base", kind: "prep", ...portion, yieldUnit: "each", notes: "SECRET-NOTE", lines: [{ ingredientId: bun.id, quantity: "1", unit: "each" }] });
    await createRecipe(db, source, { name: 'GF "Melt", large', kind: "menu", ...portion, notes: "SECRET-NOTE", lines: [{ subRecipeId: prep.id, quantity: "1", unit: "each" }, { ingredientId: cheese, quantity: "2.5", unit: "scoop", trimYield: "0.9" }] });

    const before = await template();
    expect(await syncDueTemplates(db, new Date("2026-12-22T09:00:00Z"))).toBe(1);
    const t = await template();
    expect(t).toMatchObject({ version: before.version + 1, recipeCount: 4, syncNote: null });
    expect(t.recipesCsv.startsWith(before.recipesCsv.trimEnd())).toBe(true);
    const by = new Map(t.ingredients.map((i) => [i.name, i]));
    expect([...by.keys()]).toEqual(["Test bread", "Test cheese", "Test GF bun", "Test cola, box", "Test odd pack"]);
    expect(by.get("Test GF bun")).toMatchObject({ itemNumber: "GF-9", pack: "76.8 oz", customUnits: { case: "24" } });
    expect(by.get("Test cola, box")).toMatchObject({ itemNumber: "CO-9", pack: "1 box" });
    expect(by.get("Test odd pack")).toMatchObject({ itemNumber: null, pack: null });
    // The missing unit is filled in, and the value already in the set is kept.
    expect(by.get("Test cheese")!.customUnits).toEqual({ slice: "20", scoop: "30" });
    expect(JSON.stringify(t)).not.toContain("SECRET");
  });

  it("gives a new signup everything", async () => {
    const fresh = await newStore("Fresh");
    const r = await applyTemplate(db, fresh, "synthetic", "2026-12-23");
    expect(r).toMatchObject({ ingredientsCreated: 5, recipesCreated: 4, recipesKept: 0, recipeProblems: [] });
  });

  it("lets an existing store pull in the additions without touching its own recipes", async () => {
    expect((await appliedVersions(db, store)).get("synthetic")).toBeLessThan((await template()).version);
    // The store changed one shared recipe and already wrote its own version of a new one.
    const bread = await ingredientId(store, "Test bread");
    const melt = await recipeId(store, "Test Melt");
    await addRecipeVersion(db, store, melt, { ...portion, effectiveFrom: "2026-01-01", lines: [{ ingredientId: bread, quantity: "3", unit: "each" }] });
    const mine = await createRecipe(db, store, { name: "prep: gf BASE", kind: "prep", ...portion, effectiveFrom: "2026-02-01", yieldUnit: "each", lines: [{ ingredientId: bread, quantity: "2", unit: "each" }] });
    const r = await applyTemplate(db, store, "synthetic", "2026-12-23");
    expect(r).toMatchObject({ ingredientsCreated: 3, recipesCreated: 0, recipesKept: 1 });
    expect((await db.select().from(recipeVersions).where(eq(recipeVersions.recipeId, mine.id))).length).toBe(1);
    // This store's cheese has no "scoop", so that recipe is reported and leaves nothing behind.
    expect(r.recipeProblems).toHaveLength(1);
    expect(r.recipeProblems[0].reason).toContain("scoop");
    expect(await recipeId(store, 'GF "Melt", large')).toBeUndefined();
    expect(await db.select().from(menuItems).where(and(eq(menuItems.organizationId, store.organizationId), eq(menuItems.name, 'GF "Melt", large')))).toEqual([]);
    // Once the unit is there, it goes into the set's existing book.
    await updateIngredient(db, store, await ingredientId(store, "Test cheese"), { name: "Test cheese", category: "food", baseUnit: "g", customUnits: { slice: "20", scoop: "30" } });
    expect(await applyTemplate(db, store, "synthetic", "2026-12-23")).toMatchObject({ recipesCreated: 1, recipeProblems: [] });
    expect(await db.select().from(recipeBooks).where(and(eq(recipeBooks.organizationId, store.organizationId), eq(recipeBooks.source, "franchise")))).toHaveLength(1);
    expect((await appliedVersions(db, store)).get("synthetic")).toBe((await template()).version);
  });

  it("runs once a week, and leaves edits, renames and deletions out", async () => {
    const v = (await template()).version;
    const bun = await ingredientId(source, "Test GF bun");
    await updateIngredient(db, source, bun, { name: "Test GF bun, renamed", category: "food", baseUnit: "each", eachWeightG: "50", customUnits: { case: "10" }, active: false });
    await addRecipeVersion(db, source, await recipeId(source, "Test Melt"), { ...portion, lines: [{ ingredientId: bun, quantity: "9", unit: "each" }] });
    expect(await syncDueTemplates(db, new Date("2026-12-28T09:00:00Z"))).toBe(0);
    expect(await syncDueTemplates(db, new Date("2026-12-29T09:00:00Z"))).toBe(1);
    const t = await template();
    expect(t.version).toBe(v);
    expect(t.ingredients.map((i) => i.name)).not.toContain("Test GF bun, renamed");
    expect(t.ingredients.find((i) => i.name === "Test GF bun")).toMatchObject({ eachWeightG: "90.700000", customUnits: { case: "24" } });
    // A new recipe with the renamed ingredient uses the set's name for it.
    await createRecipe(db, source, { name: "GF Side", kind: "menu", ...portion, lines: [{ ingredientId: bun, quantity: "1", unit: "each" }] });
    expect(await syncTemplate(db, templateId)).toMatchObject({ ingredients: [], recipes: ["GF Side"] });
    expect((await template()).recipesCsv).toContain("GF Side,menu,2026-08-17,1,portion,ingredient,Test GF bun,1,each");
  });

  it("leaves out a recipe that would not work from the set, and says so", async () => {
    // In the source store this ingredient now weighs in grams per "tray"; the set has a different base unit for it.
    const bread = await ingredientId(source, "Test bread");
    await updateIngredient(db, source, bread, { name: "Test bread", category: "food", baseUnit: "g", customUnits: { tray: "800" } });
    await createRecipe(db, source, { name: "Bread Tray", kind: "menu", ...portion, lines: [{ ingredientId: bread, quantity: "1", unit: "tray" }] });
    const v = (await template()).version;
    const r = await syncTemplate(db, templateId);
    expect(r.recipes).toEqual([]);
    expect(r.note).toContain("Bread Tray");
    expect((await template())).toMatchObject({ version: v, syncNote: r.note });
  });

  it("only lets a platform admin in the source store share right away", async () => {
    expect(await code(shareAdditionsNow(db, store, "synthetic"))).toBe("forbidden");
    process.env.PLATFORM_ADMIN_USER_IDS = `${source.userId},${store.userId}`;
    expect(await code(shareAdditionsNow(db, store, "synthetic"))).toBe("not_found");
    expect(await code(shareAdditionsNow(db, { ...source, role: "employee" }, "synthetic"))).toBe("forbidden");
    expect(await code(shareAdditionsNow(db, source, "synthetic"))).toBe("ok");
  });
});
