import { describe, expect, it } from "vitest";
import { compareDay, entryHours, shiftInstants, typedTimes, workDateFor } from "../timeClock";

const TZ = "America/New_York";
// December: New York is UTC-5.
const at = (s: string) => new Date(`${s}:00-05:00`);
const shift = (shiftDate: string, startTime: string, endTime: string, breakMinutes = 0) => ({ shiftDate, startTime, endTime, breakMinutes });
const entry = (i: string, o: string | null, breakMinutes = 0) => ({ clockIn: at(i), clockOut: o ? at(o) : null, breakMinutes });
const SINCE = at("2026-12-01T00:00");
const day = (shifts: Parameters<typeof compareDay>[0], entries: Parameters<typeof compareDay>[1], now: string) => {
  const c = compareDay(shifts, entries, at(now), TZ, SINCE);
  return { ...c, scheduled: c.scheduled.toNumber(), worked: c.worked.toNumber(), difference: c.difference?.toDecimalPlaces(2).toNumber() ?? null, flags: c.flags.map((f) => f.text) };
};

describe("work date", () => {
  it("puts an early clock-in on the shift it's for, even before the business day starts", () => {
    expect(workDateFor(at("2026-12-10T03:55"), [shift("2026-12-10", "04:00", "12:00")], TZ, "04:00")).toBe("2026-12-10");
    expect(workDateFor(at("2026-12-10T03:55"), [], TZ, "04:00")).toBe("2026-12-09");
  });
  it("keeps a return from break after midnight on the closing shift's day", () => {
    const shifts = [shift("2026-12-10", "18:00", "05:00"), shift("2026-12-11", "06:00", "10:00")];
    expect(workDateFor(at("2026-12-11T04:30"), shifts, TZ, "04:00")).toBe("2026-12-10");
  });
  it("uses the business date when no shift is close", () => {
    expect(workDateFor(at("2026-12-10T09:00"), [shift("2026-12-10", "17:00", "22:00")], TZ, "04:00")).toBe("2026-12-10");
  });
});

describe("typed times", () => {
  it("reads an earlier out time as the next day", () => {
    const t = typedTimes("2026-12-10", "18:00", "01:30", TZ);
    expect(t.clockOut!.getTime() - t.clockIn.getTime()).toBe(7.5 * 3_600_000);
    expect(shiftInstants(shift("2026-12-10", "18:00", "00:00"), TZ).end).toEqual(at("2026-12-11T00:00"));
  });
  it("counts real hours across a clock change", () => {
    // Clocks go back at 2 AM on Nov 1, 2026, so 10 PM to 4 AM is 7 hours.
    const t = typedTimes("2026-10-31", "22:00", "04:00", TZ);
    expect(entryHours({ ...t, breakMinutes: 0 }, at("2026-12-01T00:00")).toNumber()).toBe(7);
  });
});

describe("worked vs scheduled", () => {
  const eight = [shift("2026-12-10", "08:00", "16:00", 30)];
  it("matches a shift worked as planned, within the grace period", () => {
    expect(day(eight, [entry("2026-12-10T08:04", "2026-12-10T12:00"), entry("2026-12-10T12:30", "2026-12-10T16:04")], "2026-12-10T20:00")).toMatchObject({ scheduled: 7.5, worked: 7.5, difference: 0, flags: [] });
  });
  it("points out late, early and unscheduled", () => {
    expect(day(eight, [entry("2026-12-10T08:12", "2026-12-10T14:55")], "2026-12-10T20:00").flags).toEqual(["In 12 min late", "Out 1 h 5 min early"]);
    expect(day([], [entry("2026-12-10T08:00", "2026-12-10T10:00")], "2026-12-10T20:00")).toMatchObject({ difference: 2, flags: ["Not scheduled"] });
  });
  it("waits for the shift to end before calling someone short or gone early", () => {
    expect(day(eight, [entry("2026-12-10T08:00", "2026-12-10T12:00")], "2026-12-10T12:15")).toMatchObject({ worked: 4, difference: null, flags: [] });
    expect(day(eight, [entry("2026-12-10T08:00", null)], "2026-12-10T10:30")).toMatchObject({ worked: 2.5, difference: null, onClock: true });
  });
  it("tells not in yet from a no-show", () => {
    expect(day(eight, [], "2026-12-10T08:03").flags).toEqual([]);
    expect(day(eight, [], "2026-12-10T08:30").flags).toEqual(["Not in yet"]);
    expect(day(eight, [], "2026-12-10T17:00")).toMatchObject({ difference: -7.5, flags: ["No clock-in"] });
  });
  it("doesn't expect clock-ins from before the clock was turned on", () => {
    expect(day([shift("2026-11-30", "08:00", "16:00")], [], "2026-12-10T17:00")).toMatchObject({ difference: null, flags: [] });
  });
  it("counts a missed clock-out as nothing and asks for a fix", () => {
    expect(day(eight, [entry("2026-12-10T08:00", null)], "2026-12-11T09:00")).toMatchObject({ worked: 0, difference: null, needsFix: true, onClock: false, flags: ["No clock-out"] });
  });
  it("takes a manager's break off", () => {
    expect(day(eight, [entry("2026-12-10T08:00", "2026-12-10T16:00", 30)], "2026-12-10T20:00")).toMatchObject({ worked: 7.5, difference: 0 });
  });
});
