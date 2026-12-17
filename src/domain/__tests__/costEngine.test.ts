import { describe, expect, it } from "vitest";
import {
  actualCogs,
  actualFoodCostPercent,
  applyReceiptToWac,
  countVariance,
  netPurchases,
  primeCost,
  purchasingRatio,
  rollingPurchasingRatio,
  theoreticalUsage,
  virtualInventory,
} from "../costEngine";
import { D, ZERO } from "../money";

// SYNTHETIC: numbers below come from the spec's worked examples, not a real restaurant.

describe("spec section 7 worked example", () => {
  const cogs = actualCogs({
    beginning: { value: "8000", verifiedComplete: true },
    ending: { value: "7700", verifiedComplete: true },
    netPurchases: "6460",
    purchasesComplete: true,
  });

  it("actual COGS = 8000 + 6460 − 7700 = 6760", () => {
    expect(cogs.value?.toFixed(2)).toBe("6760.00");
    expect(cogs.kind).toBe("actual");
  });

  it("actual food cost = 27.20%", () => {
    expect(actualFoodCostPercent(cogs, "24850", true).value?.toFixed(2)).toBe("27.20");
  });

  it("purchasing ratio = 26.00%", () => {
    const r = purchasingRatio({ purchases: "6460", sales: "24850", salesComplete: true, purchasesComplete: true });
    expect(r.value?.toFixed(2)).toBe("26.00");
    expect(r.kind).toBe("purchasing");
  });

  it("ham: 50 + 100 − 110 − 2 = 38 expected; counted 35 → −3 lb variance", () => {
    const v = virtualInventory({ lastVerifiedQuantity: "50", received: "100", theoreticalUsage: "110", waste: "2" });
    expect(v.expectedQuantity?.toString()).toBe("38");
    expect(countVariance("35", v.expectedQuantity!, "4.25").quantity.toString()).toBe("-3");
    expect(countVariance("35", v.expectedQuantity!, "4.25").cost.toFixed(2)).toBe("-12.75");
  });
});

describe("actual COGS guards", () => {
  it("is suppressed without a verified ending count", () => {
    const r = actualCogs({ beginning: { value: 1, verifiedComplete: true }, ending: null, netPurchases: 1, purchasesComplete: true });
    expect(r.value).toBeNull();
    expect(r.status).toBe("suppressed");
  });
  it("is suppressed when the boundary count is a spot check", () => {
    const r = actualCogs({
      beginning: { value: 1, verifiedComplete: true },
      ending: { value: 1, verifiedComplete: false },
      netPurchases: 1,
      purchasesComplete: true,
    });
    expect(r.value).toBeNull();
  });
  it("handles transfers", () => {
    const r = actualCogs({
      beginning: { value: "1000", verifiedComplete: true },
      ending: { value: "900", verifiedComplete: true },
      netPurchases: "500",
      purchasesComplete: true,
      transfersIn: "50",
      transfersOut: "20",
    });
    expect(r.value?.toString()).toBe("630");
  });
});

describe("purchasing ratio", () => {
  it("suppresses zero sales", () => {
    expect(purchasingRatio({ purchases: 10, sales: 0, salesComplete: true, purchasesComplete: true }).value).toBeNull();
  });
  it("suppresses incomplete sales", () => {
    expect(purchasingRatio({ purchases: 10, sales: 100, salesComplete: false, purchasesComplete: true }).status).toBe("suppressed");
  });
  it("flags partial periods", () => {
    const r = purchasingRatio({ purchases: 10, sales: 100, salesComplete: true, purchasesComplete: true, partial: true });
    expect(r.status).toBe("partial");
    expect(r.value?.toString()).toBe("10");
  });
  it("avoids floating-point drift", () => {
    const r = purchasingRatio({ purchases: "0.1", sales: "0.3", salesComplete: true, purchasesComplete: true });
    expect(r.value?.toDecimalPlaces(10).toString()).toBe("33.3333333333");
  });
});

describe("rolling ratios are sum/sum, not an average of percentages", () => {
  const weeks = [
    { purchases: "1000", sales: "2000", salesComplete: true, purchasesComplete: true }, // 50%
    { purchases: "3000", sales: "10000", salesComplete: true, purchasesComplete: true }, // 30%
    { purchases: "2600", sales: "10000", salesComplete: true, purchasesComplete: true },
    { purchases: "2800", sales: "10000", salesComplete: true, purchasesComplete: true },
  ];
  it("4-week ratio = 9400 / 32000 = 29.375%", () => {
    const r = rollingPurchasingRatio(weeks, 4);
    expect(r[3].value?.toString()).toBe("29.375");
    // Averaging the weekly percentages would give (50+30+26+28)/4 = 33.5% — wrong.
    expect(r[3].value?.toString()).not.toBe("33.5");
  });
  it("suppresses windows without enough weeks", () => {
    const r = rollingPurchasingRatio(weeks, 4);
    expect(r[0].value).toBeNull();
    expect(r[2].value).toBeNull();
  });
  it("suppresses a window containing an incomplete week", () => {
    const w = [...weeks];
    w[1] = { ...w[1], salesComplete: false };
    expect(rollingPurchasingRatio(w, 4)[3].value).toBeNull();
  });
});

describe("net purchases", () => {
  it("subtracts credits and keeps beverage separate by default", () => {
    const n = netPurchases({
      approvedLines: [
        { category: "food", amount: "1000.00" },
        { category: "beverage", amount: "300.00" },
        { category: "packaging", amount: "50.00" },
      ],
      credits: [{ category: "food", amount: "45.10" }],
      allocatedCosts: [{ category: "food", amount: "12.00" }],
    });
    expect(n.toFixed(2)).toBe("966.90");
  });
  it("includes beverage when configured for combined COGS", () => {
    const n = netPurchases({
      approvedLines: [
        { category: "food", amount: "1000" },
        { category: "beverage", amount: "300" },
      ],
      credits: [],
      scope: { categories: ["food", "beverage"] },
    });
    expect(n.toString()).toBe("1300");
  });
  it("treats credit amounts entered as negatives the same as positives", () => {
    const n = netPurchases({ approvedLines: [{ category: "food", amount: "100" }], credits: [{ category: "food", amount: "-10" }] });
    expect(n.toString()).toBe("90");
  });
});

describe("theoretical usage", () => {
  const recipes = [
    { menuItemId: "ham-sandwich", lines: [{ ingredientId: "ham", quantity: "0.25" }, { ingredientId: "bread", quantity: "2" }] },
    // Batch recipe: 10 lb raw brisket with 80% trim yield makes 20 portions.
    { menuItemId: "brisket", yieldQuantity: "20", lines: [{ ingredientId: "brisket", quantity: "8", trimYield: "0.8" }] },
  ];
  it("multiplies recipe quantities by items sold, adjusting yield", () => {
    const r = theoreticalUsage(
      [
        { menuItemId: "ham-sandwich", quantity: "40" },
        { menuItemId: "brisket", quantity: "10" },
        { menuItemId: "soup", quantity: "10" },
      ],
      recipes,
    );
    expect(r.usageByIngredient.get("ham")?.toString()).toBe("10");
    expect(r.usageByIngredient.get("bread")?.toString()).toBe("80");
    expect(r.usageByIngredient.get("brisket")?.toString()).toBe("5");
    expect(r.unmappedItems).toEqual(["soup"]);
    expect(r.coveragePercent?.toFixed(2)).toBe("83.33");
  });
});

describe("virtual inventory", () => {
  it("never treats unknown usage as zero", () => {
    const v = virtualInventory({ lastVerifiedQuantity: "10", received: "5", theoreticalUsage: null });
    expect(v.expectedQuantity).toBeNull();
    expect(v.status).toBe("incomplete");
  });
  it("does not clamp negative balances", () => {
    const v = virtualInventory({ lastVerifiedQuantity: "5", received: "0", theoreticalUsage: "8" });
    expect(v.expectedQuantity?.toString()).toBe("-3");
    expect(v.status).toBe("negative");
  });
  it("requires a starting count", () => {
    expect(virtualInventory({ lastVerifiedQuantity: null, received: "5", theoreticalUsage: "1" }).status).toBe("incomplete");
  });
});

describe("weighted average cost", () => {
  it("blends receipts", () => {
    let s = { quantity: ZERO, unitCost: null as ReturnType<typeof D> | null };
    s = applyReceiptToWac(s, "10", "2.00");
    s = applyReceiptToWac(s, "30", "3.00");
    expect(s.quantity.toString()).toBe("40");
    expect(s.unitCost?.toString()).toBe("2.75");
  });
  it("flags negative stock before a receipt", () => {
    const s = applyReceiptToWac({ quantity: D(-2), unitCost: D(1) }, "5", "2");
    expect(s.warning).toMatch(/negative/);
  });
});

describe("prime cost", () => {
  const actual = actualCogs({
    beginning: { value: "8000", verifiedComplete: true },
    ending: { value: "7700", verifiedComplete: true },
    netPurchases: "6460",
    purchasesComplete: true,
  });
  it("is actual only with actual COGS and payroll labor", () => {
    const p = primeCost({ cogs: actual, labor: { amount: "7000", source: "payroll", includesEmployerTaxes: true }, netSales: "24850" });
    expect(p.kind).toBe("actual");
    expect(p.amount?.toString()).toBe("13760");
    expect(p.value?.toFixed(2)).toBe("55.37");
  });
  it("is labeled estimated with scheduled labor", () => {
    const p = primeCost({ cogs: actual, labor: { amount: "7000", source: "scheduled", includesEmployerTaxes: false }, netSales: "24850" });
    expect(p.kind).toBe("estimated");
    expect(p.warnings.length).toBe(2);
  });
});
