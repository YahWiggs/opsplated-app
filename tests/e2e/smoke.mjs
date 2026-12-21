// End-to-end smoke test against a running app. SYNTHETIC data only.
// Usage: BASE_URL=http://localhost:3000 CHROME=/usr/bin/google-chrome node tests/e2e/smoke.mjs [screenshotDir]
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const OUT = process.argv[2] ?? "/tmp";
const email = `e2e-${Date.now()}@example.test`;
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const page = await ctx.newPage();
const step = (s) => console.log("•", s);
page.on("pageerror", (e) => console.log("PAGE ERROR", e.message));

step("sign up");
await page.goto(`${BASE}/sign-up`);
await page.screenshot({ path: `${OUT}/01-sign-up.png` });
await page.fill('input[name="name"]', "Test Manager");
await page.fill('input[name="email"]', email);
await page.fill('input[name="password"]', "correct-horse-battery");
await page.click("button:has-text('Create account')");
await page.waitForURL(/onboarding/);

step("onboarding");
await page.fill('input[name="organizationName"]', "Synthetic Diner Co");
await page.fill('input[name="locationName"]', "Main St");
await page.selectOption('select[name="timezone"]', "America/New_York");
await page.fill('input[name="foodTargetPercent"]', "28");
await page.screenshot({ path: `${OUT}/02-onboarding.png` });
await page.click("button:has-text('Create location')");
await page.waitForURL(/\/l\/[0-9a-f-]{36}$/);
const base = new URL(page.url()).pathname;
await page.screenshot({ path: `${OUT}/03-overview-empty.png`, fullPage: true });

step("upload invoice");
await page.goto(`${BASE}${base}/invoices`);
const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click("button:has-text('Choose files')")]);
await chooser.setFiles({ name: "synthetic-invoice.csv", mimeType: "text/csv", buffer: readFileSync("tests/fixtures/synthetic-broadline-invoice.csv") });
await page.waitForURL(/invoices\/[0-9a-f-]{36}/);
for (let i = 0; i < 10 && (await page.locator("text=Reading this file").count()); i++) {
  await page.waitForTimeout(800);
  await page.reload();
}
await page.screenshot({ path: `${OUT}/04-invoice-review.png`, fullPage: true });

step("categorize and approve");
const cats = page.locator('select[aria-label="Category"]');
const n = await cats.count();
for (let i = 0; i < n; i++) {
  const desc = await page.locator('input[aria-label="Description"]').nth(i).inputValue();
  await cats.nth(i).selectOption(desc.includes("COLA") ? "beverage" : "food");
}
await page.click("button:has-text('Approve and post')");
await page.waitForSelector("text=Approved and posted");
await page.reload();
await page.screenshot({ path: `${OUT}/05-invoice-posted.png`, fullPage: true });

step("duplicate upload is blocked");
await page.goto(`${BASE}${base}/invoices`);
const [chooser2] = await Promise.all([page.waitForEvent("filechooser"), page.click("button:has-text('Choose files')")]);
await chooser2.setFiles({ name: "same-again.csv", mimeType: "text/csv", buffer: readFileSync("tests/fixtures/synthetic-broadline-invoice.csv") });
await page.waitForSelector("text=already uploaded");
await page.screenshot({ path: `${OUT}/06-duplicate-blocked.png` });

step("enter weekly sales");
await page.goto(`${BASE}${base}/sales`);
await page.check('input[value="weekly"]');
await page.fill('input[name="startDate"]', "2026-12-07");
await page.fill('input[name="endDate"]', "2026-12-13");
await page.fill('input[name="netFood"]', "912.50");
await page.fill('input[name="tax"]', "75.28");
await page.click("button:has-text('Save for review')");
await page.waitForURL(/sales\/[0-9a-f-]{36}/);
await page.click("button:has-text('Approve')");
await page.waitForSelector("text=Approved");
await page.screenshot({ path: `${OUT}/07-sales-approved.png`, fullPage: true });

step("dashboard");
await page.goto(`${BASE}${base}`);
await page.screenshot({ path: `${OUT}/08-overview.png`, fullPage: true });
const row = page.locator("tr", { hasText: "Dec 7 – Dec 13" });
const text = await row.innerText();
console.log("week row:", text.replace(/\s+/g, " "));
if (!text.includes("$237.47") || !text.includes("$912.50") || !text.includes("26.02%")) throw new Error("Dashboard numbers are wrong");


// ---------------------------------------------------------------------------
// Phase 2: inventory, counts, recipes, item sales, food cost
// ---------------------------------------------------------------------------
step("ingredients");
const addIngredient = async (name, category, baseUnit, displayUnit, area) => {
  await page.goto(`${BASE}${base}/inventory/ingredients`);
  await page.fill('input[name="name"]', name);
  await page.selectOption('select[name="category"]', category);
  await page.selectOption('select[name="baseUnit"]', baseUnit);
  await page.selectOption('select[name="displayUnit"]', displayUnit);
  await page.fill('input[name="storageArea"]', area);
  await page.click("button:has-text('Add ingredient')");
  await page.waitForSelector(`text=Added ${name}.`);
};
await addIngredient("Ham, smoked sliced", "food", "g", "lb", "Walk-in");
await addIngredient("Sourdough loaf", "food", "each", "each", "Dry storage");
await addIngredient("Brisket, choice", "food", "g", "lb", "Walk-in");
await addIngredient("Cola syrup", "beverage", "ml", "gal", "Bar");
await page.screenshot({ path: `${OUT}/11-ingredients.png`, fullPage: true });

step("link invoice products");
const link = async (text, ingredient, opts = {}) => {
  await page.goto(`${BASE}${base}/inventory/products?all=1`);
  const card = page.locator(".card", { hasText: text }).first();
  await card.locator('select[name="ingredientId"]').selectOption({ label: ingredient });
  if (opts.catchWeight) await card.locator('input[name="catchWeight"]').check();
  await card.locator("button:has-text('Save link')").click();
  await card.locator("text=Linked.").waitFor();
};
await page.goto(`${BASE}${base}/inventory/products`);
await page.screenshot({ path: `${OUT}/12-link-products.png`, fullPage: true });
await link("HAM SMOKED SLICED", "Ham, smoked sliced");
await link("BREAD SOURDOUGH LOAF", "Sourdough loaf");
await link("CREDIT - DAMAGED BREAD", "Sourdough loaf");
await link("BRISKET CHOICE", "Brisket, choice", { catchWeight: true });
await link("COLA SYRUP BIB", "Cola syrup");
await page.goto(`${BASE}${base}/inventory`);
await page.screenshot({ path: `${OUT}/13-inventory.png`, fullPage: true });
const hamRow = await page.locator("tr", { hasText: "Ham, smoked sliced" }).innerText();
if (!hamRow.includes("24.00 lb")) throw new Error(`Ham should show 24 lb received, got: ${hamRow}`);

const count = async (type, date, values, shot) => {
  await page.goto(`${BASE}${base}/inventory/counts`);
  await page.selectOption('select[name="type"]', type);
  await page.fill('input[name="businessDate"]', date);
  await page.click("button:has-text('Start count')");
  await page.waitForURL(/counts\/[0-9a-f-]{36}/);
  for (const [name, v] of Object.entries(values)) {
    if (v === "none") await page.locator(".card", { hasText: name }).locator("button:has-text('None on hand')").click();
    else {
      await page.fill(`input[aria-label="${name} amount"]`, v.amount);
      if (v.unit) await page.selectOption(`select[aria-label="${name} unit"]`, v.unit);
      if (v.cost) await page.fill(`input[aria-label="${name} cost"]`, v.cost);
    }
  }
  await page.click("button:has-text('Save')");
  await page.waitForSelector("text=All saved");
  if (shot) await page.screenshot({ path: `${OUT}/${shot}`, fullPage: true });
  await page.click("button:has-text('Approve count')");
  // After approval the page shows the read-only count with its status.
  await page.waitForSelector("text=Total value");
  if (!(await page.locator("h1 + .pill, .pill:has-text('Complete')").count())) throw new Error("Count should be complete");
};
step("opening count");
await count("opening", "2026-12-06", {
  "Ham, smoked sliced": { amount: "50", unit: "lb", cost: "4.80" },
  "Sourdough loaf": { amount: "10", cost: "2.00" },
  "Brisket, choice": "none",
  "Cola syrup": "none",
}, "14-opening-count.png");
step("closing count");
await count("full", "2026-12-13", {
  "Ham, smoked sliced": { amount: "35", unit: "lb" },
  "Sourdough loaf": { amount: "20" },
  "Brisket, choice": { amount: "10" },
  "Cola syrup": "none",
});
await page.screenshot({ path: `${OUT}/15-count-approved.png`, fullPage: true });

step("recipe");
await page.goto(`${BASE}${base}/recipes/new`);
await page.fill('input[placeholder="Ham Sandwich"]', "Ham Sandwich");
await page.fill('input[type="date"]', "2026-12-01");
const ingSel = page.locator('select[aria-label="Ingredient"]');
await ingSel.nth(0).selectOption({ label: "Ham, smoked sliced" });
await page.locator('select[aria-label="Unit"]').nth(0).selectOption("oz");
await page.locator('input[aria-label="Quantity"]').nth(0).fill("4");
await ingSel.nth(1).selectOption({ label: "Sourdough loaf" });
await page.locator('input[aria-label="Quantity"]').nth(1).fill("0.25");
await page.click("button:has-text('Save recipe')");
await page.waitForURL(/recipes\/[0-9a-f-]{36}/);
await page.screenshot({ path: `${OUT}/16-recipe.png`, fullPage: true });

step("item sales");
const rows = ["business_date,item,quantity,net_sales"];
for (let d = 7; d <= 13; d++) rows.push(`2026-12-${String(d).padStart(2, "0")},Ham Sandwich,10,90.00`, `2026-12-${String(d).padStart(2, "0")},Drip Coffee,8,16.00`);
await page.goto(`${BASE}${base}/sales/items`);
const [chooser3] = await Promise.all([page.waitForEvent("filechooser"), page.click("button:has-text('Choose files')")]);
await chooser3.setFiles({ name: "item-sales.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
await page.waitForURL(/sales\/items\/[0-9a-f-]{36}/);
await page.selectOption('select[aria-label="Map Drip Coffee"]', "ignore:");
await page.waitForTimeout(800);
await page.screenshot({ path: `${OUT}/17-item-sales.png`, fullPage: true });
await page.click("button:has-text('Approve')");
await page.waitForSelector(".pill:has-text('Approved')");

step("food cost");
await page.goto(`${BASE}${base}/reports/food-cost`);
await page.screenshot({ path: `${OUT}/18-food-cost.png`, fullPage: true });
const fc = await page.locator("section.card").first().innerText();
console.log("food cost:", fc.replace(/\s+/g, " ").slice(0, 400));
// Synthetic: begin 260.00, purchases 237.47, end 35×4.8667 + 20×2.0125 + 10×4.89 = 259.48 → COGS 237.99 / 912.50 = 26.08%
if (!fc.includes("26.08%")) throw new Error("Actual food cost is wrong");
if (!fc.includes("100.0% of items sold have recipes")) throw new Error("Coverage should be 100%");

step("mobile");
const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
const mp = await m.newPage();
await mp.goto(`${BASE}${base}`);
await mp.screenshot({ path: `${OUT}/09-mobile-overview.png`, fullPage: true });
await mp.goto(`${BASE}${base}/invoices`);
await mp.screenshot({ path: `${OUT}/10-mobile-upload.png` });
await mp.goto(`${BASE}${base}/inventory/counts`);
await mp.selectOption('select[name="type"]', "spot");
await mp.locator('input[name="ingredientIds"]').first().check();
await mp.click("button:has-text('Start count')");
await mp.waitForURL(/counts\/[0-9a-f-]{36}/);
await mp.screenshot({ path: `${OUT}/19-mobile-count.png`, fullPage: true });

await browser.close();
console.log("E2E smoke passed");
