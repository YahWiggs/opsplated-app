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

step("mobile");
const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
const mp = await m.newPage();
await mp.goto(`${BASE}${base}`);
await mp.screenshot({ path: `${OUT}/09-mobile-overview.png`, fullPage: true });
await mp.goto(`${BASE}${base}/invoices`);
await mp.screenshot({ path: `${OUT}/10-mobile-upload.png` });

await browser.close();
console.log("E2E smoke passed");
