import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { franchiseTemplates, recipeBooks } from "@/db/schema";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { applyTemplate, franchiseBookName, listTemplates, saveTemplateFile } from "@/server/services/franchiseTemplates";
import { createIngredient } from "@/server/services/inventory";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import {
  addRecipeVersion,
  bookChoices,
  createRecipe,
  getRecipeBookDetail,
  importRecipesCsv,
  listRecipeBooks,
  searchRecipes,
  updateRecipeBook,
} from "@/server/services/recipes";
import { createUser, freshDb } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
let owner: LocationContext;
let other: LocationContext;
const ing: Record<string, string> = {};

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
  owner = await store("Book Owner");
  other = await store("Other Tenant");
  ing.ham = (await createIngredient(db, owner, { name: "Ham, sliced", category: "food", baseUnit: "g" })).id;
  ing.bun = (await createIngredient(db, owner, { name: "Bun", category: "food", baseUnit: "each" })).id;
});
afterAll(async () => {
  delete process.env.PLATFORM_ADMIN_USER_IDS;
  await close();
});

describe("recipe books", () => {
  let sandwich: string;
  let firstBook: string;
  let q1Book: string;

  it("puts the first hand-made recipe in a new book and later edits in the newest book", async () => {
    sandwich = (await createRecipe(db, owner, {
      name: "Ham Melt", kind: "menu", effectiveFrom: "2026-10-01", yieldQuantity: "1", yieldUnit: "portion",
      lines: [{ ingredientId: ing.ham, quantity: "3", unit: "oz" }, { ingredientId: ing.bun, quantity: "1", unit: "each" }],
    })).id;
    const { books } = await listRecipeBooks(db, owner, "2026-12-01");
    expect(books).toHaveLength(1);
    expect(books[0]).toMatchObject({ name: "My recipes", source: "manual", effectiveFrom: "2026-10-01", recipes: 1, status: "current" });
    firstBook = books[0].id;
    await createRecipe(db, owner, {
      name: "Plain Bun", kind: "menu", effectiveFrom: "2026-09-15", yieldQuantity: "1", yieldUnit: "portion",
      lines: [{ ingredientId: ing.bun, quantity: "1", unit: "each" }],
    });
    const after = await listRecipeBooks(db, owner, "2026-12-01");
    expect(after.books).toHaveLength(1);
    // A version that starts earlier moves the book's start date back.
    expect(after.books[0]).toMatchObject({ recipes: 2, effectiveFrom: "2026-09-15" });
  });

  it("starts a named book for an update and marks it current or upcoming by date", async () => {
    await addRecipeVersion(db, owner, sandwich, {
      effectiveFrom: "2027-01-05", yieldQuantity: "1", yieldUnit: "portion", book: { newName: "Q1 2027 menu" },
      lines: [{ ingredientId: ing.ham, quantity: "4", unit: "oz" }, { ingredientId: ing.bun, quantity: "1", unit: "each" }],
    });
    const before = await listRecipeBooks(db, owner, "2026-12-20");
    expect(before.books.map((b) => [b.name, b.status])).toEqual([["Q1 2027 menu", "upcoming"], ["My recipes", "current"]]);
    q1Book = before.books[0].id;
    const later = await listRecipeBooks(db, owner, "2027-02-01");
    expect(later.books.map((b) => b.status)).toEqual(["current", "past"]);
    expect((await bookChoices(db, owner)).map((b) => b.name)).toEqual(["Q1 2027 menu", "My recipes"]);
  });

  it("lists a book's own changes, or every recipe in use on its start date", async () => {
    const mine = await getRecipeBookDetail(db, owner, firstBook, "2027-02-01");
    expect(mine.rows.map((r) => [r.name, r.version, r.status, r.replacedBy])).toEqual([["Ham Melt", 1, "replaced", 2], ["Plain Bun", 1, "in use", null]]);
    const q1 = await getRecipeBookDetail(db, owner, q1Book, "2026-12-20");
    expect(q1.rows.map((r) => [r.name, r.version, r.status])).toEqual([["Ham Melt", 2, "upcoming"]]);
    const all = await getRecipeBookDetail(db, owner, q1Book, "2027-02-01", true);
    expect(all.rows.map((r) => [r.name, r.version, r.bookName])).toEqual([["Ham Melt", 2, "Q1 2027 menu"], ["Plain Bun", 1, "My recipes"]]);
  });

  it("adds to a chosen book, and keeps books per tenant", async () => {
    await addRecipeVersion(db, owner, sandwich, {
      effectiveFrom: "2027-01-20", yieldQuantity: "1", yieldUnit: "portion", book: { id: q1Book },
      lines: [{ ingredientId: ing.ham, quantity: "5", unit: "oz" }, { ingredientId: ing.bun, quantity: "1", unit: "each" }],
    });
    expect((await getRecipeBookDetail(db, owner, q1Book, "2027-02-01")).rows.map((r) => [r.version, r.status])).toEqual([[2, "replaced"], [3, "in use"]]);
    expect(await code(getRecipeBookDetail(db, other, q1Book, "2027-02-01"))).toBe("not_found");
    expect(await code(addRecipeVersion(db, other, sandwich, { effectiveFrom: "2027-03-01", yieldQuantity: "1", yieldUnit: "portion", lines: [] }))).toBe("not_found");
    expect((await listRecipeBooks(db, other, "2027-02-01")).books).toHaveLength(0);
    expect(await code(updateRecipeBook(db, other, q1Book, { name: "Hijack" }))).toBe("not_found");
  });

  it("renames a book", async () => {
    await updateRecipeBook(db, owner, q1Book, { name: "  Q1 2027 menu updated ", notes: "More ham" });
    const d = await getRecipeBookDetail(db, owner, q1Book, "2027-02-01");
    expect(d.book).toMatchObject({ name: "Q1 2027 menu updated", notes: "More ham" });
    expect(await code(updateRecipeBook(db, owner, q1Book, { name: " " }))).toBe("bad_request");
    expect(await code(updateRecipeBook(db, { ...owner, role: "employee" }, q1Book, { name: "x" }))).toBe("forbidden");
  });

  it("puts a CSV import in one book, and makes no book when nothing new is added", async () => {
    const csv = `recipe,kind,effective_from,yield_quantity,yield_unit,item_type,item,quantity,unit,usable_yield
Bun Basket,menu,2027-04-01,1,portion,ingredient,Bun,3,each,
Ham Side,menu,2027-03-15,1,portion,ingredient,"Ham, sliced",2,oz,
`;
    const r = await importRecipesCsv(db, owner, csv, { name: "Schlotzskys Q2 updated" });
    expect(r.created).toBe(2);
    const book = (await getRecipeBookDetail(db, owner, r.bookId!, "2027-05-01")).book!;
    expect(book).toMatchObject({ name: "Schlotzskys Q2 updated", source: "import", effectiveFrom: "2027-03-15" });
    const again = await importRecipesCsv(db, owner, csv, { name: "Duplicate" });
    expect(again).toMatchObject({ created: 0, skipped: 2, bookId: null });
    expect((await listRecipeBooks(db, owner, "2027-05-01")).books.map((b) => b.name)).not.toContain("Duplicate");
  });

  it("finds recipes by name without loading books", async () => {
    expect((await searchRecipes(db, owner, "ham")).map((r) => r.name)).toEqual(["Ham Melt", "Ham Side"]);
    expect(await searchRecipes(db, owner, "%")).toEqual([]);
    expect(await searchRecipes(db, other, "ham")).toEqual([]);
  });

  it("names a franchise set's book by quarter and counts its recipes without reading the CSV", async () => {
    expect(franchiseBookName("Schlotzsky's", "2026-12-19")).toBe("Schlotzsky's Q4 2026");
    expect(franchiseBookName("Schlotzsky's", "2027-01-02")).toBe("Schlotzsky's Q1 2027");
    const admin = await createUser(db, "Admin");
    process.env.PLATFORM_ADMIN_USER_IDS = admin;
    await saveTemplateFile(db, admin, { key: "synthetic", name: "Synthetic Brand" }, "ingredient,category,base_unit\nBrand bun,food,each\n");
    await saveTemplateFile(db, admin, { key: "synthetic", name: "Synthetic Brand" }, "recipe,kind,effective_from,yield_quantity,yield_unit,item_type,item,quantity,unit,usable_yield\nBrand Bun Plate,menu,2027-01-01,1,portion,ingredient,Brand bun,2,each,\n");
    expect((await listTemplates(db)).find((t) => t.key === "synthetic")?.recipeCount).toBe(1);
    // Sets saved before the count column existed are counted once on read.
    await db.update(franchiseTemplates).set({ recipeCount: null });
    expect((await listTemplates(db)).find((t) => t.key === "synthetic")?.recipeCount).toBe(1);
    const r = await applyTemplate(db, other, "synthetic", "2026-12-19");
    expect(r.bookId).toBeTruthy();
    const [b] = await db.select().from(recipeBooks).where(eq(recipeBooks.id, r.bookId!));
    expect(b).toMatchObject({ name: "Synthetic Brand Q4 2026", source: "franchise", effectiveFrom: "2027-01-01" });
    expect((await applyTemplate(db, other, "synthetic", "2026-12-19")).bookId).toBeNull();
  });
});
