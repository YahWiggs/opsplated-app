import { describe, expect, it } from "vitest";
import { D } from "../money";
import { caseLabel, casePackFrom, innerPackName, packWords, withCaseUnits } from "../inventory/casePack";
import { totalCount } from "../inventory/ledger";

// SYNTHETIC: all quantities below are made up for tests.

const LB = "453.59237";
const cheese = { baseUnit: "g" as const };
const caseOf4x5lb = D(LB).times(20).toString();

describe("case contents for counting", () => {
  it("reads inner bags from the pack text", () => {
    const cp = casePackFrom(caseOf4x5lb, "4/5 LB", "CHEESE CHEDDAR SHRED BAG")!;
    expect(cp.innerCount).toBe(4);
    expect(cp.innerName).toBe("bag");
    expect(cp.innerSize).toBe("5 lb");
    expect(D(cp.innerBase!).div(LB).toFixed(4)).toBe("5.0000");
    expect(caseLabel(cp)).toBe("1 case = 4 bags × 5 lb");
  });

  it("falls back to pack, and knows #10 cans", () => {
    expect(innerPackName("CHEESE CHEDDAR SHRED")).toBe("pack");
    expect(innerPackName("TOMATO DICED", "6/#10")).toBe("can");
    expect(innerPackName("WATER SPRING 24/16.9 OZ BTL")).toBe("bottle");
  });

  it("has no inner packs for a single-pack case", () => {
    const cp = casePackFrom(D(LB).times(50).toString(), "50#", "FLOUR")!;
    expect(cp.innerCount).toBeNull();
    expect(caseLabel(cp)).toBeNull();
    expect(casePackFrom(null, "4/5 LB")).toBeNull();
  });

  it("lets a count be entered as 1 case or 4 bags, and both total the same", () => {
    const cp = casePackFrom(caseOf4x5lb, "4/5 LB", "SHRED BAG");
    const units = withCaseUnits(cheese, cp);
    const asCase = totalCount({ cases: "1", caseSizeBase: caseOf4x5lb, partialQuantity: null, partialUnit: null }, units);
    const asBags = totalCount({ cases: null, caseSizeBase: caseOf4x5lb, partialQuantity: "4", partialUnit: "bag" }, units);
    const mixed = totalCount({ cases: "2", caseSizeBase: caseOf4x5lb, partialQuantity: "2", partialUnit: "bags" }, units);
    expect(asCase.status === "counted" && asCase.quantity.div(LB).toFixed(2)).toBe("20.00");
    expect(asBags.status === "counted" && asBags.quantity.div(LB).toFixed(2)).toBe("20.00");
    expect(mixed.status === "counted" && mixed.quantity.div(LB).toFixed(2)).toBe("50.00");
  });

  it("keeps an ingredient's own unit when the names clash", () => {
    const cp = casePackFrom(caseOf4x5lb, "4/5 LB", "BAG");
    const units = withCaseUnits({ ...cheese, customUnits: { bag: "100" } }, cp);
    expect(units.customUnits.bag).toBe("100");
    expect(units.customUnits.case).toBe(caseOf4x5lb);
  });

  it("describes stock as cases and bags", () => {
    const cp = casePackFrom(caseOf4x5lb, "4/5 LB", "BAG");
    expect(packWords(D(LB).times(47).toString(), cp)).toBe("2 cases, 1 bag");
    expect(packWords(D(LB).times(40).toString(), cp)).toBe("2 cases");
    expect(packWords(D(LB).times(3).toString(), cp)).toBeNull();
  });
});
