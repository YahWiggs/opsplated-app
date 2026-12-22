import { and, eq, sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { inventoryMovements, memberships, vendorProducts } from "@/db/schema";
import { D } from "@/domain/money";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { runPendingJobs } from "@/server/jobs";
import { approveCount, casePacks, createCountSession, getCountSheet, saveCountEntries, voidCount } from "@/server/services/counts";
import { foodCostPeriods } from "@/server/services/foodCost";
import { createIngredient, getIngredient, listVendorProducts, mapVendorProduct, stockState } from "@/server/services/inventory";
import { approveAndPostInvoice, getInvoiceForReview, reopenInvoice, saveInvoiceReview, uploadInvoiceDocument } from "@/server/services/invoices";
import { approveItemSales, getItemSalesImport, importItemSalesFile } from "@/server/services/itemSales";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import {
  addRecipeVersion,
  createModifier,
  createRecipe,
  exportRecipesCsv,
  getRecipeDetail,
  importRecipesCsv,
  listMenuItems,
  mapPosName,
} from "@/server/services/recipes";
import { approveSalesReport, enterSalesManually } from "@/server/services/sales";
import { createUser, freshDb, MemoryStorage } from "./setup";

// All data in this file is SYNTHETIC.

const LB = D("453.59237");
const OZ = D("28.349523125");

let db: Db;
let close: () => Promise<void>;
const storage = new MemoryStorage();
let owner: LocationContext;
let employee: LocationContext;
let ownerB: LocationContext;
const ing: Record<string, string> = {};
const csv = readFileSync("tests/fixtures/synthetic-broadline-invoice.csv");
let invoiceId: string;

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

async function dbError(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return String((e as { cause?: Error }).cause?.message ?? e);
  }
  return "no error";
}

async function onHand(id: string) {
  return (await stockState(db, owner)).get(id);
}

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const a = await createUser(db, "Owner A");
  const b = await createUser(db, "Owner B");
  const e = await createUser(db, "Cook A");
  const orgA = await createOrganizationWithLocation(db, a, {
    organizationName: "Synthetic Diner Co", locationName: "Main St", timezone: "America/New_York", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false,
  });
  const orgB = await createOrganizationWithLocation(db, b, {
    organizationName: "Other Tenant LLC", locationName: "Elm St", timezone: "America/Chicago", weekStart: 1, businessDayCutoff: "04:00", includeBeverageInCogs: false,
  });
  await db.insert(memberships).values({ userId: e, organizationId: orgA.organization.id, locationId: orgA.location.id, role: "employee" });
  owner = await resolveLocationAccess(db, a, orgA.location.id);
  ownerB = await resolveLocationAccess(db, b, orgB.location.id);
  employee = await resolveLocationAccess(db, e, orgA.location.id);
});

afterAll(async () => close());

describe("ingredient catalog", () => {
  it("creates ingredients with canonical base units", async () => {
    ing.ham = (await createIngredient(db, owner, { name: "Ham, smoked sliced", category: "food", baseUnit: "g", displayUnit: "lb", storageArea: "Walk-in" })).id;
    ing.bread = (await createIngredient(db, owner, { name: "Sourdough loaf", category: "food", baseUnit: "each", storageArea: "Dry storage" })).id;
    ing.brisket = (await createIngredient(db, owner, { name: "Brisket, choice", category: "food", baseUnit: "g", displayUnit: "lb", storageArea: "Walk-in" })).id;
    ing.cola = (await createIngredient(db, owner, { name: "Cola syrup", category: "beverage", baseUnit: "ml", displayUnit: "gal", storageArea: "Bar" })).id;
    expect((await getIngredient(db, owner, ing.ham)).displayUnit).toBe("lb");
  });

  it("rejects duplicates, bad units and staff edits", async () => {
    await expectAppError(createIngredient(db, owner, { name: "HAM, SMOKED SLICED", category: "food", baseUnit: "g" }), "conflict");
    await expectAppError(createIngredient(db, owner, { name: "Milk", category: "food", baseUnit: "ml", displayUnit: "lb" }), "bad_request");
    await expectAppError(createIngredient(db, employee, { name: "Eggs", category: "food", baseUnit: "each" }), "forbidden");
  });

  it("hides another tenant's ingredients", async () => {
    await expectAppError(getIngredient(db, ownerB, ing.ham), "not_found");
  });
});

describe("receiving invoices into stock", () => {
  it("posts the invoice with no stock effect until products are mapped", async () => {
    const inv = await uploadInvoiceDocument(db, storage, owner, { bytes: csv, name: "invoice.csv" });
    invoiceId = inv.id;
    await runPendingJobs(db, storage);
    const view = await getInvoiceForReview(db, storage, owner, invoiceId);
    const saved = await saveInvoiceReview(db, owner, invoiceId, {
      expectedVersion: view.invoice.version,
      vendorId: null,
      newVendorName: view.invoice.vendorNameRaw,
      invoiceNumber: view.invoice.invoiceNumber,
      deliveryDate: view.invoice.deliveryDate,
      subtotal: view.invoice.subtotal,
      tax: view.invoice.tax,
      fees: view.invoice.fees,
      discount: view.invoice.discount,
      total: view.invoice.total,
      isCreditMemo: false,
      lines: view.lines.map((l) => ({
        lineNumber: l.lineNumber, sku: l.sku, description: l.description, quantity: l.quantity, unit: l.unit, packSize: l.packSize,
        unitPrice: l.unitPrice, lineTotal: l.lineTotal, category: l.description?.includes("COLA") ? "beverage" : "food",
      })),
    });
    await approveAndPostInvoice(db, owner, invoiceId, { expectedVersion: saved.version });
    const moves = await db.select().from(inventoryMovements);
    expect(moves).toHaveLength(0);
    const unmapped = await listVendorProducts(db, owner, { unmappedOnly: true });
    expect(unmapped.map((p) => p.sku).sort()).toEqual(["100234", "200871", "330019", "410077", "990001"]);
    expect(unmapped.find((p) => p.sku === "100234")?.lastPackSize).toBe("2/6 LB");
  });

  async function vp(sku: string) {
    const [row] = await db.select().from(vendorProducts).where(eq(vendorProducts.sku, sku));
    return row.id;
  }

  it("back-posts receipts when products are mapped, including credits and catch weight", async () => {
    await mapVendorProduct(db, owner, await vp("100234"), { ingredientId: ing.ham, packSize: "2/6 LB" });
    await mapVendorProduct(db, owner, await vp("200871"), { ingredientId: ing.bread, packSize: "12 CT" });
    await mapVendorProduct(db, owner, await vp("990001"), { ingredientId: ing.bread, packSize: "12 CT" });
    await mapVendorProduct(db, owner, await vp("330019"), { ingredientId: ing.brisket, catchWeight: true });
    await mapVendorProduct(db, owner, await vp("410077"), { ingredientId: ing.cola, packSize: "5 GAL" });

    const ham = (await onHand(ing.ham))!;
    expect(ham.quantity.div(LB).toFixed(2)).toBe("24.00");
    expect(ham.unitCost!.times(LB).toFixed(4)).toBe("4.8667");
    const bread = (await onHand(ing.bread))!;
    expect(bread.quantity.toNumber()).toBe(24); // 36 received − 12 credited
    expect(bread.unitCost!.toFixed(4)).toBe("2.0125");
    const brisket = (await onHand(ing.brisket))!;
    expect(brisket.quantity.div(LB).toFixed(4)).toBe(D("72.37").div("4.89").toFixed(4));
    const moves = await db.select().from(inventoryMovements);
    expect(moves.find((m) => m.type === "return")).toBeTruthy();
  });

  it("re-maps without double counting and keeps an audit trail", async () => {
    const id = await vp("100234");
    await mapVendorProduct(db, owner, id, { ingredientId: ing.ham, packSize: "2/5 LB" });
    expect((await onHand(ing.ham))!.quantity.div(LB).toFixed(2)).toBe("20.00");
    await mapVendorProduct(db, owner, id, { ingredientId: ing.ham, packSize: "2/6 LB" });
    expect((await onHand(ing.ham))!.quantity.div(LB).toFixed(2)).toBe("24.00");
    // Mapping twice with the same values posts nothing new.
    const before = (await db.select().from(inventoryMovements)).length;
    await mapVendorProduct(db, owner, id, { ingredientId: ing.ham, packSize: "2/6 LB" });
    expect((await db.select().from(inventoryMovements)).length).toBe(before);
  });

  it("reverses stock when an invoice is reopened and restores it on re-approval", async () => {
    const reopened = await reopenInvoice(db, owner, invoiceId, "Fix a typo");
    expect((await onHand(ing.ham))!.quantity.isZero()).toBe(true);
    expect((await onHand(ing.bread))!.quantity.isZero()).toBe(true);
    await approveAndPostInvoice(db, owner, invoiceId, { expectedVersion: reopened.version });
    expect((await onHand(ing.ham))!.quantity.div(LB).toFixed(2)).toBe("24.00");
    expect((await onHand(ing.bread))!.quantity.toNumber()).toBe(24);
  });

  it("makes stock movements immutable at the database level", async () => {
    expect(await dbError(db.execute(sql`update inventory_movements set quantity = 0`))).toMatch(/immutable/);
    expect(await dbError(db.execute(sql`delete from inventory_movements`))).toMatch(/immutable/);
  });
});

describe("physical counts", () => {
  let opening: string;

  it("lets staff count but not approve; missing differs from zero", async () => {
    const s = await createCountSession(db, employee, { type: "opening", businessDate: "2026-12-06" });
    opening = s.id;
    const r = await saveCountEntries(db, employee, s.id, [
      { ingredientId: ing.ham, partialQuantity: "50", partialUnit: "lb", manualUnitCost: "4.80" },
      { ingredientId: ing.bread, partialQuantity: "10", manualUnitCost: "2.00" },
      { ingredientId: ing.brisket, cases: "0" },
    ]);
    expect(r.errors).toEqual([]);
    const sheet = await getCountSheet(db, owner, s.id);
    const status = Object.fromEntries(sheet.lines.map((l) => [l.ing.name, l.line.status]));
    expect(status["Brisket, choice"]).toBe("counted");
    expect(status["Cola syrup"]).toBe("missing");
    await expectAppError(approveCount(db, employee, s.id, { expectedVersion: 1 }), "forbidden");
  });

  it("saves two people's lines at the same time without losing either", async () => {
    await Promise.all([
      saveCountEntries(db, employee, opening, [{ ingredientId: ing.cola, partialQuantity: "0" }]),
      saveCountEntries(db, owner, opening, [{ ingredientId: ing.ham, partialQuantity: "50", partialUnit: "lb", manualUnitCost: "4.80" }]),
    ]);
    const sheet = await getCountSheet(db, owner, opening);
    expect(sheet.lines.every((l) => l.line.status === "counted")).toBe(true);
  });

  it("reports line errors instead of saving bad numbers", async () => {
    const r = await saveCountEntries(db, employee, opening, [{ ingredientId: ing.bread, partialQuantity: "1", partialUnit: "lb" }]);
    expect(r.errors[0].error).toMatch(/weight per each/);
  });

  it("approves a complete opening count with manual costs before any invoice", async () => {
    const { summary } = await approveCount(db, owner, opening, { expectedVersion: 1 });
    expect(summary!.complete).toBe(true);
    expect(D(summary!.valuation.food).toFixed(2)).toBe("260.00"); // 50 lb × 4.80 + 10 × 2.00
    expect(summary!.missingCount).toEqual([]);
    expect(await dbError(db.execute(sql`update count_lines set quantity_base = 0 where session_id = ${opening}`))).toMatch(/immutable/);
    await expectAppError(saveCountEntries(db, owner, opening, [{ ingredientId: ing.ham, partialQuantity: "1" }]), "invalid_state");
  });

  it("marks a full count with an uncounted item as incomplete, and allows one boundary per date", async () => {
    const s = await createCountSession(db, owner, { type: "full", businessDate: "2026-12-09" });
    await saveCountEntries(db, owner, s.id, [{ ingredientId: ing.ham, partialQuantity: "30", partialUnit: "lb" }]);
    const { summary } = await approveCount(db, owner, s.id, { expectedVersion: 1 });
    expect(summary!.complete).toBe(false);
    expect(summary!.missingCount.map((m) => m.name)).toContain("Sourdough loaf");
    const dup = await createCountSession(db, owner, { type: "full", businessDate: "2026-12-09" });
    await saveCountEntries(db, owner, dup.id, [{ ingredientId: ing.ham, partialQuantity: "30", partialUnit: "lb" }]);
    await expectAppError(approveCount(db, owner, dup.id, { expectedVersion: 1 }), "conflict");
    await voidCount(db, owner, s.id, "Partial count by mistake");
    await voidCount(db, owner, dup.id, "Not needed");
  });

  it("uses the opening count plus receipts for on-hand stock", async () => {
    const ham = (await onHand(ing.ham))!;
    expect(ham.quantity.div(LB).toFixed(2)).toBe("74.00"); // 50 counted + 24 received
    expect(ham.verified).toBe(true);
  });

  it("counts unopened inner packs from the invoice pack size (2/6 LB = 2 packs of 6 lb)", async () => {
    const packs = await casePacks(db, owner, [ing.ham]);
    const ham = packs.get(ing.ham)!;
    expect(ham.innerCount).toBe(2);
    expect(D(ham.caseBase).div(LB).toFixed(2)).toBe("12.00");
    const s = await createCountSession(db, owner, { type: "spot", businessDate: "2026-12-10", ingredientIds: [ing.ham] });
    const r = await saveCountEntries(db, owner, s.id, [{ ingredientId: ing.ham, cases: "1", partialQuantity: "3", partialUnit: ham.innerName! }]);
    expect(r.errors).toEqual([]);
    const sheet = await getCountSheet(db, owner, s.id);
    expect(D(sheet.lines[0].line.quantityBase!).div(LB).toFixed(2)).toBe("30.00"); // 12 + 3 × 6
    await voidCount(db, owner, s.id, "Test of pack counting");
  });

  it("spot counts never become inventory boundaries", async () => {
    const s = await createCountSession(db, owner, { type: "spot", businessDate: "2026-12-10", ingredientIds: [ing.ham] });
    await saveCountEntries(db, owner, s.id, [{ ingredientId: ing.ham, partialQuantity: "60", partialUnit: "lb" }]);
    const { summary } = await approveCount(db, owner, s.id, { expectedVersion: 1 });
    expect(summary!.complete).toBe(false);
    expect((await onHand(ing.ham))!.quantity.div(LB).toFixed(2)).toBe("60.00");
  });

  it("hides another tenant's counts", async () => {
    await expectAppError(getCountSheet(db, ownerB, opening), "not_found");
    expect((await stockState(db, ownerB)).size).toBe(0);
  });
});

describe("recipes, item sales and food cost", () => {
  let sandwich: string;
  let smoked: string;

  it("builds versioned recipes with a prep sub-recipe and trim", async () => {
    smoked = (await createRecipe(db, owner, {
      name: "Smoked brisket", kind: "prep", effectiveFrom: "2026-12-01", yieldQuantity: "4", yieldUnit: "lb",
      lines: [{ ingredientId: ing.brisket, quantity: "5", unit: "lb" }],
    })).id;
    sandwich = (await createRecipe(db, owner, {
      name: "Ham Sandwich", kind: "menu", effectiveFrom: "2026-12-01", yieldQuantity: "1", yieldUnit: "portion",
      lines: [{ ingredientId: ing.ham, quantity: "4", unit: "oz" }, { ingredientId: ing.bread, quantity: "0.25", unit: "each" }],
    })).id;
    await createRecipe(db, owner, {
      name: "Brisket Plate", kind: "menu", effectiveFrom: "2026-12-01", yieldQuantity: "1", yieldUnit: "portion",
      lines: [{ subRecipeId: smoked, quantity: "6", unit: "oz" }],
    });
    // From Dec 10 the sandwich gets 5 oz of ham.
    await addRecipeVersion(db, owner, sandwich, {
      effectiveFrom: "2026-12-10", yieldQuantity: "1", yieldUnit: "portion",
      lines: [{ ingredientId: ing.ham, quantity: "5", unit: "oz" }, { ingredientId: ing.bread, quantity: "0.25", unit: "each" }],
    });
    await createModifier(db, owner, { name: "Add Ham", lines: [{ ingredientId: ing.ham, quantity: "2", unit: "oz" }] });
    const items = await listMenuItems(db, owner);
    expect(items.map((i) => i.item.name).sort()).toEqual(["Brisket Plate", "Ham Sandwich"]);
    const detail = await getRecipeDetail(db, owner, sandwich, "2026-12-11");
    expect(detail.currentVersion).toBe(2);
    expect(detail.versions).toHaveLength(2);
  });

  it("rejects cycles, bad conversions and edits to saved versions", async () => {
    const plate = (await listMenuItems(db, owner)).find((i) => i.item.name === "Brisket Plate")!.item.recipeId!;
    await expectAppError(addRecipeVersion(db, owner, smoked, { effectiveFrom: "2026-12-20", yieldQuantity: "1", yieldUnit: "portion", lines: [{ subRecipeId: plate, quantity: "1", unit: "portion" }] }), "bad_request");
    await expectAppError(addRecipeVersion(db, owner, sandwich, { effectiveFrom: "2026-12-21", yieldQuantity: "1", yieldUnit: "portion", lines: [{ ingredientId: ing.ham, quantity: "1", unit: "cup" }] }), "bad_request");
    await expectAppError(addRecipeVersion(db, owner, sandwich, { effectiveFrom: "2026-12-10", yieldQuantity: "1", yieldUnit: "portion", lines: [{ ingredientId: ing.ham, quantity: "1", unit: "oz" }] }), "conflict");
    expect(await dbError(db.execute(sql`update recipe_lines set quantity = 1`))).toMatch(/immutable/);
  });

  it("closes the week with a complete count and sales", async () => {
    const s = await createCountSession(db, owner, { type: "full", businessDate: "2026-12-13" });
    await saveCountEntries(db, owner, s.id, [
      { ingredientId: ing.ham, partialQuantity: "35", partialUnit: "lb" },
      { ingredientId: ing.bread, partialQuantity: "20" },
      { ingredientId: ing.brisket, partialQuantity: "10", partialUnit: "lb" },
      { ingredientId: ing.cola, cases: "0" },
    ]);
    const { summary } = await approveCount(db, owner, s.id, { expectedVersion: 1 });
    expect(summary!.complete).toBe(true);
    const sales = await enterSalesManually(db, owner, {
      startDate: "2026-12-07", endDate: "2026-12-13", netFood: "912.50", netBeverage: "120.00", netOther: null, discounts: null, refunds: null, tax: null, tips: null, giftCardSold: null,
    });
    await approveSalesReport(db, owner, sales.id, { expectedVersion: sales.version });
  });

  it("shows actual food cost but suppresses theoretical without item sales", async () => {
    const [p] = await foodCostPeriods(db, owner);
    expect(p.start).toBe("2026-12-07");
    expect(p.end).toBe("2026-12-13");
    expect(p.netPurchases).toBe("237.47");
    expect(p.cogs.status).toBe("ok");
    // Ending value uses moving average cost from receipts.
    const endHam = D(35).times(D("116.80").div(24));
    const endBread = D(20).times(D("24.15").div(12));
    const endBrisket = D(10).times("4.89");
    const endValue = endHam.plus(endBread).plus(endBrisket);
    expect(p.endCount.value).toBe(endValue.toFixed(2));
    const cogs = D(260).plus("237.47").minus(endValue);
    expect(p.cogs.value).toBe(cogs.toFixed(2));
    expect(p.actualPercent.value).toBe(cogs.div("912.50").times(100).toFixed(2));
    expect(p.purchasingPercent.value).toBe("26.02");
    expect(p.theoretical.status).toBe("suppressed");
  });

  it("imports item sales, maps POS names and blocks overlapping imports", async () => {
    const rows = ["business_date,item,quantity,net_sales,prepared_voids"];
    for (let d = 7; d <= 13; d++) {
      const date = `2026-12-${String(d).padStart(2, "0")}`;
      rows.push(`${date},HAM SANDWICH,10,90.00,0`, `${date},Brisket Plate,3,45.00,0`, `${date},Add Ham,2,4.00,0`, `${date},Coffee,5,10.00,0`);
    }
    const file = Buffer.from(rows.join("\n"));
    const imp = await importItemSalesFile(db, storage, owner, { bytes: file, name: "items.csv" });
    const view = await getItemSalesImport(db, owner, imp.id);
    expect(view.names.find((n) => n.alias === "coffee")?.target).toBeUndefined();
    expect(view.names.find((n) => n.alias === "ham sandwich")?.target?.menuItemId).toBeTruthy();
    await approveItemSales(db, owner, imp.id, { expectedVersion: imp.version });

    const [partial] = await foodCostPeriods(db, owner);
    expect(partial.theoretical.status).toBe("partial");
    expect(partial.theoretical.unmappedNames).toEqual(["Coffee"]);
    await mapPosName(db, owner, "Coffee", { ignored: true });

    const again = await importItemSalesFile(db, storage, owner, { bytes: Buffer.from(rows.slice(0, 3).join("\n")), name: "dup.csv" });
    await expectAppError(approveItemSales(db, owner, again.id, { expectedVersion: again.version }), "overlap");
  });

  it("computes theoretical cost across a recipe version change, with modifiers and sub-recipe yield", async () => {
    const [p] = await foodCostPeriods(db, owner);
    expect(p.theoretical.status).toBe("ok");
    expect(p.theoretical.coveragePercent).toBe("100.0");
    const hamOz = D(3 * 10 * 4).plus(4 * 10 * 5).plus(7 * 2 * 2); // v1 Dec 7–9, v2 Dec 10–13, modifiers
    const breadEach = D(70).times("0.25");
    const brisketOz = D(21).times(6).times(D(5).div(4)); // 6 oz cooked from 4 lb out of 5 lb raw
    const theo = hamOz.times(OZ).times(D("116.80").div(D(24).times(LB)))
      .plus(breadEach.times(D("24.15").div(12)))
      .plus(brisketOz.times(OZ).times(D("4.89").div(LB)));
    expect(p.theoretical.cogs).toBe(theo.toFixed(2));
    expect(p.theoretical.percent).toBe(theo.div("912.50").times(100).toFixed(2));
    expect(p.variancePoints).toBe(D(p.actualPercent.value!).minus(p.theoretical.percent!).toFixed(2));
  });

  it("round-trips recipes through CSV into another tenant without leaking ids", async () => {
    const text = await exportRecipesCsv(db, owner);
    expect(text.split(/\r?\n/)[0]).toBe("recipe,kind,effective_from,yield_quantity,yield_unit,item_type,item,quantity,unit,usable_yield");
    await expectAppError(importRecipesCsv(db, ownerB, text), "bad_request"); // B has no such ingredients
    for (const [name, base] of [["Ham, smoked sliced", "g"], ["Sourdough loaf", "each"], ["Brisket, choice", "g"]] as const)
      await createIngredient(db, ownerB, { name, category: "food", baseUnit: base });
    const r = await importRecipesCsv(db, ownerB, text);
    expect(r.created).toBe(4);
    const again = await importRecipesCsv(db, ownerB, text);
    expect(again).toEqual({ created: 0, skipped: 4, kept: 0, problems: [], bookId: null });
    expect((await listMenuItems(db, ownerB)).length).toBe(2);
  });

  it("keeps food cost private to each tenant", async () => {
    expect(await foodCostPeriods(db, ownerB)).toEqual([]);
    const [own] = await db.select().from(inventoryMovements).where(and(eq(inventoryMovements.locationId, ownerB.locationId)));
    expect(own).toBeUndefined();
  });
});
