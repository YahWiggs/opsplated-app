import type { Decimal } from "./money";
import type { Availability } from "./ops";
import { personWarnings, sameName, shiftWarnings, type ShiftLike, type StaffLike, type TimeOffLike } from "./schedule";

/** Shift swaps: what changes hands, and what a manager should look at first. Pure functions. */

export type CoverStatus = "asked" | "yes" | "no";

export interface SwapMove {
  shiftId: string;
  /** Who works it afterwards. Null leaves it open. */
  to: string | null;
}

export interface SwapStaff extends StaffLike {
  jobTitle: string | null;
}

/** Same shifts with the swap applied. */
export function afterSwap<T extends ShiftLike>(shifts: T[], moves: SwapMove[]): T[] {
  return shifts.map((s) => {
    const m = moves.find((x) => x.shiftId === s.id);
    return m ? { ...s, employeeName: m.to } : s;
  });
}

/**
 * Problems the swap would cause for whoever picks up a shift: overlaps, time off, availability,
 * a position they aren't set up for, and going past their limits or into overtime. Problems that
 * were already there before the swap aren't listed. `weeks` holds every shift of each week the
 * swap touches, one list per week.
 */
export function swapProblems(
  moves: SwapMove[],
  ctx: {
    weeks: ShiftLike[][];
    staff: SwapStaff[];
    availability: (Availability & { employeeName: string })[];
    timeOff: TimeOffLike[];
    weekdayOf: (date: string) => number;
    overtimeAfter: Decimal.Value;
  },
): string[] {
  const out = new Set<string>();
  for (const week of ctx.weeks) {
    const after = afterSwap(week, moves);
    for (const m of moves) {
      const shift = after.find((s) => s.id === m.shiftId);
      if (!shift || !m.to) continue;
      const name = m.to;
      for (const w of shiftWarnings(shift, { weekShifts: after, staff: ctx.staff, availability: ctx.availability, timeOff: ctx.timeOff, weekday: ctx.weekdayOf(shift.shiftDate) })) {
        out.add(`${name}: ${w.text}`);
      }
      const person = ctx.staff.find((p) => sameName(p.name, name));
      const positions = [person?.jobTitle, ...(person?.jobs ?? []).map((j) => j.position)].filter(Boolean);
      if (shift.position && positions.length && !positions.some((p) => sameName(p, shift.position))) out.add(`${name}: Not set up for ${shift.position}`);
      const before = new Set(personWarnings(name, week, ctx.staff, ctx.overtimeAfter).map((w) => w.text));
      for (const w of personWarnings(name, after, ctx.staff, ctx.overtimeAfter)) {
        // Someone who gains a shift can still be under their minimum; that isn't the swap's doing.
        if (!before.has(w.text) && !w.text.startsWith("Under")) out.add(`${name}: ${w.text}`);
      }
    }
  }
  return [...out];
}
