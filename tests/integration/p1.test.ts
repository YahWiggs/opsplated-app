import { and, eq, sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { invoices, memberships, purchasePostings, salesPeriods } from "@/db/schema";
import { D } from "@/domain/money";
import { LocationContext, resolveLocationAccess } from "@/server/access";
import { AppError } from "@/server/errors";
import { runPendingJobs } from "@/server/jobs";
import { createOrganizationWithLocation } from "@/server/services/onboarding";
import {
  approveAndPostInvoice,
  getInvoiceForReview,
  listInvoices,
  reopenInvoice,
  ReviewInput,
  saveInvoiceReview,
  uploadInvoiceDocument,
} from "@/server/services/invoices";
import { purchasingDashboard } from "@/server/services/reports";
import { approveSalesReport, enterSalesManually, getSalesReport, importSalesFile } from "@/server/services/sales";
import { createUser, freshDb, MemoryStorage } from "./setup";

// All data in this file is SYNTHETIC.

let db: Db;
let close: () => Promise<void>;
const storage = new MemoryStorage();
let ownerA: LocationContext;
let ownerB: LocationContext;
let leadA: LocationContext;

const csv = readFileSync("tests/fixtures/synthetic-broadline-invoice.csv");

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

function reviewFrom(view: Awaited<ReturnType<typeof getInvoiceForReview>>, patch: Partial<ReviewInput> = {}): ReviewInput {
  const inv = view.invoice;
  return {
    expectedVersion: inv.version,
    vendorId: inv.vendorId,
    newVendorName: inv.vendorId ? null : inv.vendorNameRaw,
    invoiceNumber: inv.invoiceNumber,
    deliveryDate: inv.deliveryDate,
    subtotal: inv.subtotal,
    tax: inv.tax,
    fees: inv.fees,
    discount: inv.discount,
    total: inv.total,
    isCreditMemo: inv.isCreditMemo,
    lines: view.lines.map((l) => ({
      lineNumber: l.lineNumber,
      sku: l.sku,
      description: l.description,
      quantity: l.quantity,
      unit: l.unit,
      packSize: l.packSize,
      unitPrice: l.unitPrice,
      lineTotal: l.lineTotal,
      category: l.category ?? (l.description?.includes("COLA") ? "beverage" : "food"),
    })),
    ...patch,
  };
}

beforeAll(async () => {
  ({ db, close } = await freshDb());
  const a = await createUser(db, "Owner A");
  const b = await createUser(db, "Owner B");
  const lead = await createUser(db, "Lead A");
  const orgA = await createOrganizationWithLocation(db, a, {
    organizationName: "Synthetic Diner Co",
    locationName: "Main St",
    timezone: "America/New_York",
    weekStart: 1,
    businessDayCutoff: "04:00",
    includeBeverageInCogs: false,
  });
  const orgB = await createOrganizationWithLocation(db, b, {
    organizationName: "Other Tenant LLC",
    locationName: "Elm St",
    timezone: "America/Chicago",
    weekStart: 1,
    businessDayCutoff: "04:00",
    includeBeverageInCogs: false,
  });
  await db.insert(memberships).values({ userId: lead, organizationId: orgA.organization.id, locationId: orgA.location.id, role: "shift_lead" });
  ownerA = await resolveLocationAccess(db, a, orgA.location.id);
  ownerB = await resolveLocationAccess(db, b, orgB.location.id);
  leadA = await resolveLocationAccess(db, lead, orgA.location.id);
});

afterAll(async () => close());

describe("invoice pipeline", () => {
  let invoiceId: string;

  it("uploads and extracts a structured invoice into review", async () => {
    const inv = await uploadInvoiceDocument(db, storage, leadA, { bytes: csv, name: "invoice.csv" });
    expect(inv.status).toBe("uploaded");
    invoiceId = inv.id;
    expect(await runPendingJobs(db, storage)).toBe(1);
    const view = await getInvoiceForReview(db, storage, ownerA, invoiceId);
    expect(view.invoice.status).toBe("needs_review");
    expect(view.invoice.invoiceNumber).toBe("SYN-10045");
    expect(view.invoice.total).toBe("340.9200");
    expect(view.lines).toHaveLength(5);
    expect(view.reconciliation.computedSubtotal).toBe("335.97");
    // Vendor not yet known, so vendor is missing; arithmetic flags the catch-weight line.
    expect(view.reconciliation.issues.some((i) => i.code === "missing_header" && i.field === "vendorId")).toBe(true);
    expect(view.reconciliation.issues.some((i) => i.code === "line_arithmetic" && i.lineNumber === 3)).toBe(true);
  });

  it("blocks the exact same file a second time", async () => {
    await expectAppError(uploadInvoiceDocument(db, storage, ownerA, { bytes: csv, name: "copy.csv" }), "duplicate");
  });

  it("does not let a shift lead approve", async () => {
    await expectAppError(approveAndPostInvoice(db, leadA, invoiceId, { expectedVersion: 1 }), "forbidden");
  });

  it("rejects stale edits (optimistic locking)", async () => {
    const view = await getInvoiceForReview(db, storage, ownerA, invoiceId);
    await expectAppError(saveInvoiceReview(db, ownerA, invoiceId, reviewFrom(view, { expectedVersion: view.invoice.version - 1 })), "conflict");
  });

  it("posts once, reconciling to the source total", async () => {
    const view = await getInvoiceForReview(db, storage, ownerA, invoiceId);
    const saved = await saveInvoiceReview(db, ownerA, invoiceId, reviewFrom(view));
    expect(saved.vendorId).not.toBeNull();
    const [p1, p2] = await Promise.allSettled([
      approveAndPostInvoice(db, ownerA, invoiceId, { expectedVersion: saved.version }),
      approveAndPostInvoice(db, ownerA, invoiceId, { expectedVersion: saved.version }),
    ]);
    expect(p1.status).toBe("fulfilled");
    expect(p2.status).toBe("fulfilled");
    const rows = await db.select().from(purchasePostings).where(eq(purchasePostings.invoiceId, invoiceId));
    const total = rows.reduce((s, r) => s.plus(r.amount), D(0));
    expect(total.toFixed(2)).toBe("340.92");
    expect(rows.filter((r) => r.kind === "credit")).toHaveLength(1);
    const food = rows.filter((r) => r.category === "food").reduce((s, r) => s.plus(r.amount), D(0));
    expect(food.toFixed(2)).toBe("237.47");
    // Fuel surcharge goes to "other" under the default (separate) policy.
    expect(rows.find((r) => r.kind === "allocation")?.category).toBe("other");
  });

  it("makes posted ledger rows immutable at the database level", async () => {
    const cause = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e) {
        return String((e as { cause?: Error }).cause?.message ?? e);
      }
      return "no error";
    };
    expect(await cause(db.execute(sql`update purchase_postings set amount = 0`))).toMatch(/immutable/);
    expect(await cause(db.execute(sql`delete from purchase_postings`))).toMatch(/immutable/);
  });

  it("flags the same invoice number in a different file as a duplicate", async () => {
    const altered = Buffer.from(csv.toString("utf8").replace("Invoice Date", "Invoice Date ").replace("HAM SMOKED SLICED", "HAM SMOKED SLICED "));
    const inv = await uploadInvoiceDocument(db, storage, ownerA, { bytes: altered, name: "resend.csv" });
    await runPendingJobs(db, storage);
    const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(row.status).toBe("duplicate");
    expect(row.duplicateOfId).toBe(invoiceId);
    // Without a reason the approval is refused as a duplicate.
    const err = await expectAppError(approveAndPostInvoice(db, ownerA, inv.id, { expectedVersion: row.version }), "duplicate");
    expect(err.details?.duplicateOfId).toBe(invoiceId);
  });

  it("reopens with reversals and re-posts without double counting", async () => {
    await reopenInvoice(db, ownerA, invoiceId, "Wrong category on cola");
    let rows = await db.select().from(purchasePostings).where(eq(purchasePostings.invoiceId, invoiceId));
    expect(rows.reduce((s, r) => s.plus(r.amount), D(0)).toFixed(2)).toBe("0.00");
    const view = await getInvoiceForReview(db, storage, ownerA, invoiceId);
    const saved = await saveInvoiceReview(db, ownerA, invoiceId, reviewFrom(view));
    await approveAndPostInvoice(db, ownerA, invoiceId, { expectedVersion: saved.version });
    rows = await db.select().from(purchasePostings).where(eq(purchasePostings.invoiceId, invoiceId));
    expect(rows.reduce((s, r) => s.plus(r.amount), D(0)).toFixed(2)).toBe("340.92");
  });
});

describe("tenant isolation", () => {
  it("hides another tenant's location", async () => {
    await expectAppError(resolveLocationAccess(db, ownerB.userId, ownerA.locationId), "not_found");
  });
  it("hides another tenant's invoices even with a known id", async () => {
    const [anyA] = await db.select().from(invoices).where(eq(invoices.locationId, ownerA.locationId)).limit(1);
    await expectAppError(getInvoiceForReview(db, storage, ownerB, anyA.id), "not_found");
    await expectAppError(approveAndPostInvoice(db, ownerB, anyA.id, { expectedVersion: anyA.version }), "not_found");
    expect(await listInvoices(db, ownerB)).toHaveLength(0);
  });
});

describe("sales imports", () => {
  const weekly = "start_date,end_date,net_food_sales,net_beverage_sales,tax,tips\n2026-11-30,2026-12-06,24850.00,0,2050.13,3100.00\n";

  it("keeps a weekly summary weekly and approves it", async () => {
    const r = await importSalesFile(db, storage, ownerA, { bytes: Buffer.from(weekly), name: "week.csv" }, { refundsIncludedInNet: true });
    const detail = await getSalesReport(db, ownerA, r.id);
    expect(detail.periods).toHaveLength(1);
    expect(detail.periods[0].granularity).toBe("weekly");
    await approveSalesReport(db, ownerA, r.id, { expectedVersion: r.version });
  });

  it("blocks a daily report inside an approved week", async () => {
    const r = await enterSalesManually(db, ownerA, {
      startDate: "2026-12-02", endDate: "2026-12-02", netFood: "3500", netBeverage: null, netOther: null,
      discounts: null, refunds: null, tax: null, tips: null, giftCardSold: null,
    });
    const detail = await getSalesReport(db, ownerA, r.id);
    expect(detail.conflicts[0].kind).toBe("daily_inside_weekly");
    expect(detail.comparisons[0].weekNetSales).toBe("24850.0000");
    await expectAppError(approveSalesReport(db, ownerA, r.id, { expectedVersion: r.version }), "overlap");
  });

  it("refuses overlapping active periods at the database level", async () => {
    const [p] = await db.select().from(salesPeriods).where(and(eq(salesPeriods.locationId, ownerA.locationId), eq(salesPeriods.active, true)));
    await expect(
      db.insert(salesPeriods).values({ ...p, id: undefined, startDate: "2026-12-03", endDate: "2026-12-03", granularity: "daily", active: true }),
    ).rejects.toThrow();
  });

  it("replaces explicitly instead of adding both", async () => {
    const days = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
    const body = "date,net_food_sales\n" + days.map((d) => `${d},3550.00`).join("\n") + "\n";
    const r = await importSalesFile(db, storage, ownerA, { bytes: Buffer.from(body), name: "days.csv" }, { refundsIncludedInNet: true });
    await approveSalesReport(db, ownerA, r.id, { expectedVersion: r.version, replaceOverlapping: true });
    const active = await db.select().from(salesPeriods).where(and(eq(salesPeriods.locationId, ownerA.locationId), eq(salesPeriods.active, true)));
    expect(active).toHaveLength(7);
    expect(active.reduce((s, p) => s.plus(p.netFoodSales!), D(0)).toFixed(2)).toBe("24850.00");
  });
});

describe("QU Summary Report import", () => {
  it("stores a 15-day QU summary as one period and checks overlaps against it", async () => {
    const qu = readFileSync("tests/fixtures/synthetic-qu-summary.csv");
    const r = await importSalesFile(db, storage, ownerB, { bytes: qu, name: "summary.csv" }, { refundsIncludedInNet: false });
    const detail = await getSalesReport(db, ownerB, r.id);
    expect(detail.periods).toHaveLength(1);
    expect(detail.periods[0]).toMatchObject({ granularity: "period", startDate: "2026-11-01", endDate: "2026-11-15", netSales: "20000.0000", netFoodSales: "18750.0000" });
    await approveSalesReport(db, ownerB, r.id, { expectedVersion: r.version });
    const day = await enterSalesManually(db, ownerB, {
      startDate: "2026-11-05", endDate: "2026-11-05", netFood: "100", netBeverage: null, netOther: null,
      discounts: null, refunds: null, tax: null, tips: null, giftCardSold: null,
    });
    const dayDetail = await getSalesReport(db, ownerB, day.id);
    expect(dayDetail.conflicts.map((c) => c.kind)).toEqual(["daily_inside_weekly"]);
    const dash = await purchasingDashboard(db, ownerB, { weeks: 4, now: new Date("2026-12-16T15:00:00Z") });
    expect(dash.periods).toHaveLength(1);
    expect(dash.periods[0]).toMatchObject({ start: "2026-11-01", end: "2026-11-15", sales: "18750.00" });
  });
});

describe("purchasing dashboard", () => {
  it("computes the week's purchasing ratio from food purchases / food sales", async () => {
    const dash = await purchasingDashboard(db, ownerA, { weeks: 4, now: new Date("2026-12-16T15:00:00Z") });
    const week = dash.weeks.find((w) => w.start === "2026-11-30")!;
    expect(week.sales).toBe("24850.00");
    expect(week.missingSalesDates).toEqual([]);
    // No food purchases that week (invoice dated 12/08), so 0.00%.
    expect(week.ratio.value).toBe("0.00");
    const invWeek = dash.weeks.find((w) => w.start === "2026-12-07")!;
    expect(invWeek.purchases).toBe("237.47");
    expect(invWeek.ratio.value).toBeNull(); // no sales for that week: suppressed, not 0 and not infinite
    expect(invWeek.ratio.status).toBe("suppressed");
    expect(dash.categorySpend.find((c) => c.category === "beverage")?.amount).toBe("98.50");
  });

  it("hides other tenants' numbers", async () => {
    const dash = await purchasingDashboard(db, ownerB, { weeks: 4, now: new Date("2026-12-16T15:00:00Z") });
    expect(dash.weeks.every((w) => w.purchases === "0.00" && w.sales === "0.00")).toBe(true);
  });
});
