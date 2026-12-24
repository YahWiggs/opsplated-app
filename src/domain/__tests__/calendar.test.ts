import { describe, expect, it } from "vitest";
import { businessDate, businessDayBounds, closeOfBusiness, receiptInstant } from "../calendar";

const TZ = "America/New_York";
const at = (local: string) => new Date(`${local}:00-05:00`);

describe("businessDate", () => {
  it("keeps work after midnight on the day before, until the cutoff", () => {
    expect(businessDate(at("2026-12-24T01:30"), TZ, "04:00")).toBe("2026-12-23");
    expect(businessDate(at("2026-12-24T04:00"), TZ, "04:00")).toBe("2026-12-24");
  });

  // A store saved its 9 PM closing time here, and the whole day's temp logs went under the day before.
  it.each(["12:00", "21:00", "23:59"])("doesn't file the day under the day before when the setting is %s", (cutoff) => {
    for (const time of ["09:42", "14:55", "20:59", "21:01", "22:13"]) expect(businessDate(at(`2026-12-23T${time}`), TZ, cutoff)).toBe("2026-12-23");
    expect(businessDate(at("2026-12-24T00:30"), TZ, cutoff)).toBe("2026-12-23");
  });

  it("agrees with the day's start, end, receipts and close count", () => {
    for (const cutoff of ["04:00", "21:00"]) {
      const { start, end } = businessDayBounds("2026-12-23", TZ, cutoff);
      expect(businessDate(start, TZ, cutoff)).toBe("2026-12-23");
      expect(businessDate(end, TZ, cutoff)).toBe("2026-12-24");
      expect(receiptInstant("2026-12-23", TZ, cutoff)).toEqual(start);
      expect(businessDate(closeOfBusiness("2026-12-23", TZ, cutoff), TZ, cutoff)).toBe("2026-12-23");
    }
  });
});
