import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { ingredients, invoices, menuItems, posAliases, recipes, vendors } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { runPendingJobs } from "@/server/jobs";
import { addBottledDrinks } from "@/server/services/bottledDrinks";
import { createImport, getItemSalesImport } from "@/server/services/itemSales";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import { createMenuItemsForPosNames } from "@/server/services/recipes";
import { purchasingDashboard } from "@/server/services/reports";
import { uploadInvoiceDocument } from "@/server/services/invoices";
import { createUser, freshDb, MemoryStorage } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
const storage = new MemoryStorage();
let owner: LocationContext;

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const u = await createUser(db, "Owner V");
  const org = await createOrganizationWithLocation(db, u, {
    organizationName: "Synthetic Drinks Co",
    locationName: "Test Ave",
    timezone: "America/New_York",
    weekStart: 1,
    businessDayCutoff: "04:00",
    includeBeverageInCogs: true,
  });
  owner = await resolveLocationAccess(db, u, org.location.id);
});

afterAll(async () => close());

const row = (rawName: string, quantity = "3") => ({ businessDate: "2026-11-02", rawName, quantity, preparedVoids: "0", netSales: "9.00" });

describe("standard vendors", () => {
  it("starts every company with BJ's, Sam's Club, Restaurant Depot and FoodServiceDirect, listed at $0", async () => {
    const vs = await db.select().from(vendors).where(eq(vendors.organizationId, owner.organizationId));
    expect(vs.map((v) => v.name).sort()).toEqual(["BJ's Wholesale Club", "FoodServiceDirect", "Restaurant Depot", "Sam's Club"]);
    const dash = await purchasingDashboard(db, owner);
    expect(dash.vendorSpend.map((v) => [v.name, v.amount])).toContainEqual(["Sam's Club", "0.00"]);
  });

  it("puts a receipt that says SAM'S CLUB #6372 on Sam's Club", async () => {
    const csv = Buffer.from("Invoice #,Vendor,Description,Qty,Unit Price,Extended\nR-1,SAM'S CLUB #6372,TEST WATER 24PK,1,4.98,4.98\n");
    const up = await uploadInvoiceDocument(db, storage, owner, { bytes: csv, name: "receipt.csv" });
    await runPendingJobs(db, storage);
    const [inv] = await db.select().from(invoices).where(eq(invoices.documentId, up.documentId));
    const [sams] = await db.select().from(vendors).where(and(eq(vendors.organizationId, owner.organizationId), eq(vendors.normalizedName, "sam s club")));
    expect(inv.vendorId).toBe(sams.id);
  });
});

describe("bottled drinks", () => {
  it("adds the drinks and links POS buttons that sell them, leaving fountain drinks alone", async () => {
    await createImport(db, owner, { startDate: "2026-11-02", endDate: "2026-11-02", rows: [row("Beverages-Bottle-Water"), row("Beverage-Bottle-Mexican Coke"), row("Fountain Soda-Powerade"), row("Beverage-Bottle-Vitamin Water")] }, null);
    // One of them already has a menu item (made from the POS name) with no recipe.
    await createMenuItemsForPosNames(db, owner, ["Beverage-Bottle-Vitamin Water"]);

    const r = await addBottledDrinks(db, owner);
    expect(r.ingredientsCreated).toHaveLength(8);
    expect(r.recipesCreated).toHaveLength(8);
    expect(r.posNamesLinked.map((l) => [l.posName, l.drink]).sort()).toEqual([
      ["Beverage-Bottle-Mexican Coke", "Mexican Coke"],
      ["Beverage-Bottle-Vitamin Water", "Vitamin Water"],
      ["Beverages-Bottle-Water", "Bottled water"],
    ]);
    const ings = await db.select().from(ingredients).where(and(eq(ingredients.organizationId, owner.organizationId), eq(ingredients.name, "Monster Energy")));
    expect(ings[0]).toMatchObject({ category: "beverage", baseUnit: "each" });
    const [vw] = await db.select({ recipe: recipes.name }).from(menuItems).innerJoin(recipes, eq(recipes.id, menuItems.recipeId)).where(eq(menuItems.name, "Beverage-Bottle-Vitamin Water"));
    expect(vw.recipe).toBe("Vitamin Water");
    const fountain = await db.select().from(posAliases).where(eq(posAliases.alias, "fountain soda-powerade"));
    expect(fountain).toHaveLength(0);

    // Running it again changes nothing.
    const again = await addBottledDrinks(db, owner);
    expect(again).toEqual({ ingredientsCreated: [], recipesCreated: [], posNamesLinked: [], posNamesSkipped: [] });
  });

  it("links a new bottled drink POS name on import", async () => {
    const imp = await createImport(db, owner, { startDate: "2026-11-03", endDate: "2026-11-03", rows: [row("Beverage-Bottle-Mexican Sprite"), row("Beverage-Monster Energy")] }, null);
    const view = await getItemSalesImport(db, owner, imp.id);
    const [sprite] = await db.select({ id: menuItems.id }).from(menuItems).where(eq(menuItems.name, "Mexican Sprite"));
    expect(view.names.find((n) => n.rawName === "Beverage-Bottle-Mexican Sprite")?.target?.menuItemId).toBe(sprite.id);
    expect(view.names.every((n) => n.target?.menuItemId)).toBe(true);
  });
});
