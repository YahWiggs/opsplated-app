import { describe, expect, it } from "vitest";
import { addDays } from "@/domain/sales/sales";
import { crewFoods, posterRange, posterSignOff, posterTheme } from "../poster";

describe("printed schedule", () => {
  it("gives everyone their own food, whatever order they come in", () => {
    const names = Array.from({ length: 30 }, (_, i) => `Person ${i}`);
    const foods = crewFoods(names);
    expect(new Set(foods.values()).size).toBe(30);
    expect(crewFoods([...names].reverse())).toEqual(foods);
  });
  it("starts sharing foods once a team is bigger than the list", () => {
    const foods = crewFoods(Array.from({ length: 75 }, (_, i) => `Person ${i}`));
    expect(foods.size).toBe(75);
    expect([...foods.values()].every(Boolean)).toBe(true);
  });
  it("changes colors and sign-off every week, for any week start day", () => {
    for (let start = 0; start < 7; start++) {
      for (let w = 0; w < 60; w++) {
        const a = addDays("2026-12-21", start + w * 7);
        const b = addDays(a, 7);
        expect(posterTheme(a).name).not.toBe(posterTheme(b).name);
        expect(posterSignOff(a)).not.toBe(posterSignOff(b));
      }
    }
  });
  it("writes the week as a short range", () => {
    expect(posterRange("2026-12-21", "2026-12-27")).toBe("Dec 21 – 27");
    expect(posterRange("2026-12-28", "2027-01-03")).toBe("Dec 28 – Jan 3");
  });
});
