import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { franchiseTemplates, ingredients, menuItems, recipes, vendorProducts, vendors } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { applyTemplate, listTemplates, saveTemplateFile } from "@/server/services/franchiseTemplates";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let admin: string;
let a: LocationContext;
let b: LocationContext;

const INGREDIENTS = `ingredient,category,base_unit,density_g_per_ml,each_weight_g,custom_units,item_number,pack
Test cheese sliced,food,g,,,"{""slice"": ""20""}",TC-100,4/5 LB
Test bread roll,food,each,,,,TB-200,12 CT
Test sauce,food,ml,,,"{""ring"": ""4""}",,
`;
const RECIPES = `recipe,kind,effective_from,yield_quantity,yield_unit,item_type,item,quantity,unit,usable_yield
Prep: Cheesy roll,prep,2025-01-01,1,each,ingredient,Test bread roll,1,each,
Prep: Cheesy roll,prep,2025-01-01,1,each,ingredient,Test cheese sliced,2,slice,
Synthetic Melt-Small,menu,2025-01-01,1,portion,recipe,Prep: Cheesy roll,1,each,
Synthetic Melt-Small,menu,2025-01-01,1,portion,ingredient,Test sauce,3,ring,
`;

async function code(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return (e as AppError).code;
  }
  return "ok";
}

async function store(name: string) {
  const u = await createUser(db, name);
  const org = await createOrganizationWithLocation(db, u, { organizationName: `${name} Co`, locationName: "Main", timezone: "America/Chicago", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false });
  return resolveLocationAccess(db, u, org.location.id);
}

beforeAll(async () => {
  ({ db, close } = await freshDb());
  admin = await createUser(db, "Platform Admin");
  process.env.PLATFORM_ADMIN_USER_IDS = ` other-id , ${admin}`;
  a = await store("Store A");
  b = await store("Store B");
});
afterAll(async () => {
  delete process.env.PLATFORM_ADMIN_USER_IDS;
  await close();
});

describe("franchise recipe sets", () => {
  it("only lets platform admins upload, and checks files before saving", async () => {
    expect(await code(saveTemplateFile(db, a.userId, { key: "synthetic", name: "Synthetic Subs" }, INGREDIENTS))).toBe("forbidden");
    expect(await code(saveTemplateFile(db, admin, { key: "Bad Key!", name: "Synthetic Subs" }, INGREDIENTS))).toBe("bad_request");
    expect(await code(saveTemplateFile(db, admin, { key: "synthetic", name: "Synthetic Subs" }, "ingredient,category,base_unit\nX,food,kg\n"))).toBe("bad_request");
    expect((await saveTemplateFile(db, admin, { key: "synthetic", name: "Synthetic Subs" }, INGREDIENTS)).count).toBe(3);
    const missing = RECIPES.replace("Test sauce", "Unknown sauce");
    expect(await code(saveTemplateFile(db, admin, { key: "synthetic", name: "Synthetic Subs" }, missing))).toBe("bad_request");
    expect((await saveTemplateFile(db, admin, { key: "synthetic", name: "Synthetic Subs" }, RECIPES)).count).toBe(2);
    const [t] = await listTemplates(db);
    expect(t).toMatchObject({ key: "synthetic", name: "Synthetic Subs", ingredientCount: 3, recipeCount: 2, version: 2 });
    expect(t).not.toHaveProperty("recipesCsv");
  });

  it("copies the set into a store, links products by item number, and is safe to run again", async () => {
    await db.insert(menuItems).values({ organizationId: a.organizationId, name: "Synthetic Melt-Small" });
    const [v] = await db.insert(vendors).values({ organizationId: a.organizationId, name: "Synthetic Foods", normalizedName: "synthetic foods" }).returning();
    await db.insert(vendorProducts).values({ organizationId: a.organizationId, vendorId: v.id, sku: "TC-100", description: "CHEESE TEST SLCD", category: "food" });
    await db.insert(vendorProducts).values({ organizationId: a.organizationId, vendorId: v.id, sku: "TB-200", description: "ROLL TEST (billed as packaging)", category: "packaging" });
    expect(await code(applyTemplate(db, { ...a, role: "employee" }, "synthetic"))).toBe("forbidden");
    const r = await applyTemplate(db, a, "synthetic");
    expect(r).toMatchObject({ ingredientsCreated: 3, recipesCreated: 2, productsLinked: 2, productsNotLinked: [] });
    const [vp] = await db.select().from(vendorProducts).where(eq(vendorProducts.sku, "TC-100"));
    expect(Number(vp.baseQuantityPerPack)).toBeCloseTo(4 * 5 * 453.59237, 3);
    const [mi] = await db.select().from(menuItems).where(eq(menuItems.organizationId, a.organizationId));
    expect(mi.recipeId).not.toBeNull();
    const again = await applyTemplate(db, a, "synthetic");
    expect(again).toMatchObject({ ingredientsCreated: 0, ingredientsExisting: 3, recipesCreated: 0, recipesSkipped: 2, productsLinked: 0 });
  });

  it("keeps each store's copy separate", async () => {
    expect((await db.select().from(ingredients).where(eq(ingredients.organizationId, b.organizationId))).length).toBe(0);
    await applyTemplate(db, b, "synthetic");
    expect((await db.select().from(recipes).where(eq(recipes.organizationId, b.organizationId))).length).toBe(2);
    expect((await db.select().from(recipes).where(eq(recipes.organizationId, a.organizationId))).length).toBe(2);
    expect(await code(applyTemplate(db, b, "missing"))).toBe("not_found");
    await db.update(franchiseTemplates).set({ active: false });
    expect(await listTemplates(db)).toEqual([]);
  });
});
