import { availabilityConflict, shiftHours, type Availability } from "./ops";
import { sameName, shortRange, span, timeOffHits, type ShiftLike, type StaffLike, type TimeOffLike } from "./schedule";
import { addDays } from "./sales/sales";

/**
 * Auto-fill: turns what each day needs into a draft week. Pure functions.
 *
 * Nobody is forced in. A person only gets a shift when they work the position, are available,
 * have no time off (approved or asked for), aren't already working that day, and stay inside
 * their own limits and under overtime. A shift nobody fits is left open with the reasons.
 */

export interface StaffingNeedLike {
  position: string;
  start: string;
  end: string;
  breakMinutes: number;
  /** Sunday to Saturday. */
  counts: number[];
}

/** One shift to fill. */
export interface Slot {
  date: string;
  position: string | null;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  /** Who worked it in the week this draft starts from. They keep it unless something is in the way. */
  preferred: string | null;
  notes: string | null;
}

export interface AutoFillStaff extends StaffLike {
  jobTitle: string | null;
  /** The store only schedules people with a login, and this person has none. */
  noLogin?: boolean;
}

export interface AutoFillContext {
  staff: AutoFillStaff[];
  /** Shifts already on the week. They never move. */
  existing: ShiftLike[];
  /** Shifts on the days either side of the week, for overnight overlaps and rest. */
  nearby: ShiftLike[];
  availability: (Availability & { employeeName: string })[];
  timeOff: TimeOffLike[];
  weekdayOf: (date: string) => number;
  overtimeAfter: number;
}

export interface FilledSlot {
  slot: Slot;
  /** Null leaves the shift open. */
  name: string | null;
  /** Why it's open, or why the person from the past week couldn't keep it. */
  reasons: string[];
}

const key = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** Every shift the staffing needs ask for on these dates. */
export function slotsFromNeeds(needs: StaffingNeedLike[], dates: string[], weekdayOf: (date: string) => number): Slot[] {
  return dates.flatMap((date) =>
    needs.flatMap((n) =>
      Array.from({ length: n.counts[weekdayOf(date)] ?? 0 }, () => ({
        date,
        position: n.position,
        startTime: n.start,
        endTime: n.end,
        breakMinutes: n.breakMinutes,
        preferred: null,
        notes: null,
      })),
    ),
  );
}

/** A past week's shifts moved `offsetDays` later, keeping only the dates being filled. */
export function slotsFromWeek(shifts: (ShiftLike & { notes: string | null })[], offsetDays: number, dates: string[]): Slot[] {
  return shifts
    .map((s) => ({
      date: addDays(s.shiftDate, offsetDays),
      position: s.position,
      startTime: s.startTime,
      endTime: s.endTime,
      breakMinutes: s.breakMinutes,
      preferred: s.employeeName,
      notes: s.notes,
    }))
    .filter((s) => dates.includes(s.date));
}

/** Staffing needs that would ask for the same shifts as a week that's already been written. */
export function needsFromWeek(shifts: ShiftLike[], staff: AutoFillStaff[], weekdayOf: (date: string) => number): StaffingNeedLike[] {
  const out = new Map<string, StaffingNeedLike>();
  for (const s of shifts) {
    const position = s.position ?? staff.find((p) => sameName(p.name, s.employeeName))?.jobTitle ?? null;
    if (!position) continue;
    const k = [key(position), s.startTime, s.endTime, s.breakMinutes].join("|");
    const need = out.get(k) ?? { position, start: s.startTime, end: s.endTime, breakMinutes: s.breakMinutes, counts: [0, 0, 0, 0, 0, 0, 0] };
    need.counts[weekdayOf(s.shiftDate)] += 1;
    out.set(k, need);
  }
  return [...out.values()].sort((a, b) => a.position.localeCompare(b.position) || a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

/**
 * The slots nobody has covered yet. A shift already on the week covers one slot of the same
 * position when it spans at least half of it; the closest match is used first.
 */
export function uncoveredSlots(slots: Slot[], existing: ShiftLike[], staff: AutoFillStaff[]): Slot[] {
  const pairs: { slot: number; shift: number; overlap: number }[] = [];
  existing.forEach((e, shift) => {
    const position = key(e.position ?? staff.find((p) => sameName(p.name, e.employeeName))?.jobTitle);
    slots.forEach((s, slot) => {
      if (s.date !== e.shiftDate) return;
      const same = !s.position || key(s.position) === position || sameName(s.preferred, e.employeeName);
      if (!same) return;
      const [a0, a1] = span(s.startTime, s.endTime);
      const [b0, b1] = span(e.startTime, e.endTime);
      const overlap = Math.min(a1, b1) - Math.max(a0, b0);
      if (overlap * 2 >= a1 - a0) pairs.push({ slot, shift, overlap: overlap / Math.max(a1 - a0, b1 - b0) + (sameName(s.preferred, e.employeeName) ? 1 : 0) });
    });
  });
  pairs.sort((a, b) => b.overlap - a.overlap || a.slot - b.slot);
  const usedSlot = new Set<number>();
  const usedShift = new Set<number>();
  for (const p of pairs) {
    if (usedSlot.has(p.slot) || usedShift.has(p.shift)) continue;
    usedSlot.add(p.slot);
    usedShift.add(p.shift);
  }
  return slots.filter((_, i) => !usedSlot.has(i));
}

/** Less than this between two shifts (a close then an open) is avoided when someone else fits. */
const REST = 10 * 60;

interface Busy {
  date: string;
  /** Minutes on one continuous clock, so shifts past midnight compare with the next day. */
  from: number;
  to: number;
  minutes: number;
}

interface Person {
  staff: AutoFillStaff;
  /** Shifts that were already there this week. */
  fixed: Busy[];
  nearby: Busy[];
  /** Indexes of the slots auto-fill has given them. */
  mine: Set<number>;
  /** The most minutes and days auto-fill may take them to. */
  capMinutes: number;
  capDays: number;
  minMinutes: number;
}

const clock = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 60_000);
const busy = (date: string, start: string, end: string, breakMinutes: number): Busy => {
  const [a, b] = span(start, end);
  const base = clock(date);
  return { date, from: base + a, to: base + b, minutes: Math.round(shiftHours(start, end, breakMinutes).times(60).toNumber()) };
};
const clash = (a: Busy, b: Busy) => a.from < b.to && b.from < a.to;

const WHY = {
  asked: "Asked for the time off",
  off: "Time off",
  unavailable: "Not available then",
  sameDay: "Already working that day",
  overlap: "Working an overlapping shift",
  hours: "Would go over their hours",
  days: "At their most days",
  hired: "Not started yet",
  noLogin: "Not linked to a login",
  gone: "Not on the roster now",
};

/** Fill the slots. The same input always gives the same draft. */
export function autoFill(slots: Slot[], ctx: AutoFillContext): FilledSlot[] {
  const items = slots.map((s) => busy(s.date, s.startTime, s.endTime, s.breakMinutes));
  const toBusy = (s: ShiftLike) => busy(s.shiftDate, s.startTime, s.endTime, s.breakMinutes);
  const people: Person[] = ctx.staff.map((staff) => {
    const own = staff.maxHoursWeek === null ? null : Number(staff.maxHoursWeek);
    // Salaried staff have no overtime, so only their own limit holds them back.
    const overtime = staff.weeklySalary !== null && own !== null ? Infinity : ctx.overtimeAfter;
    return {
      staff,
      fixed: ctx.existing.filter((s) => sameName(s.employeeName, staff.name)).map(toBusy),
      nearby: ctx.nearby.filter((s) => sameName(s.employeeName, staff.name)).map(toBusy),
      mine: new Set<number>(),
      capMinutes: Math.min(own ?? Infinity, overtime) * 60,
      capDays: staff.maxDaysWeek ?? 7,
      minMinutes: Number(staff.minHoursWeek ?? 0) * 60,
    };
  });
  const works = (p: Person, position: string | null) => !position || sameName(p.staff.jobTitle, position) || p.staff.jobs.some((j) => sameName(j.position, position));
  const isPreferred = (p: Person, i: number) => sameName(slots[i].preferred, p.staff.name);

  // What never changes while filling: time off, availability, hire date.
  const fixedBlock = (p: Person, i: number): string | null => {
    const s = slots[i];
    if (p.staff.noLogin) return WHY.noLogin;
    if (p.staff.hireDate && p.staff.hireDate > s.date) return WHY.hired;
    const off = ctx.timeOff.filter((t) => (t.status === "approved" || t.status === "pending") && sameName(t.employeeName, p.staff.name) && timeOffHits(t, s.date, s));
    if (off.length) return off.some((t) => t.status === "approved") ? WHY.off : WHY.asked;
    const avail = ctx.availability.find((a) => sameName(a.employeeName, p.staff.name) && a.weekday === ctx.weekdayOf(s.date));
    if (availabilityConflict(avail, s.startTime, s.endTime)) return WHY.unavailable;
    return null;
  };
  const blocks = people.map((p) => slots.map((_, i) => fixedBlock(p, i)));

  const taken = (p: Person) => [...p.fixed, ...[...p.mine].map((j) => items[j])];
  /** What stops this person taking the slot right now, or null when they can. */
  const block = (pi: number, i: number): string | null => {
    const p = people[pi];
    const fixed = blocks[pi][i];
    if (fixed) return fixed;
    const have = taken(p);
    if ([...have, ...p.nearby].some((b) => clash(b, items[i]))) return WHY.overlap;
    const sameDay = have.some((b) => b.date === slots[i].date);
    // A double only happens when the past week already had that person on one.
    if (sameDay && !isPreferred(p, i)) return WHY.sameDay;
    if (have.reduce((t, b) => t + b.minutes, 0) + items[i].minutes > p.capMinutes) return WHY.hours;
    if (!sameDay && new Set(have.map((b) => b.date)).size + 1 > p.capDays) return WHY.days;
    return null;
  };

  const owner: (number | null)[] = slots.map(() => null);
  const kept = new Set<number>();
  const give = (pi: number, i: number) => {
    people[pi].mine.add(i);
    owner[i] = pi;
  };
  const take = (i: number) => {
    people[owner[i]!].mine.delete(i);
    owner[i] = null;
  };

  // Past week: everyone keeps their own shifts first, and only the conflicts are filled again.
  const lost = new Map<number, string>();
  const order = slots.map((_, i) => i).sort((a, b) => items[a].from - items[b].from || a - b);
  for (const i of order) {
    if (!slots[i].preferred) continue;
    const pi = people.findIndex((p) => isPreferred(p, i));
    const why = pi < 0 ? WHY.gone : block(pi, i);
    if (why) lost.set(i, why);
    else {
      give(pi, i);
      kept.add(i);
    }
  }

  const candidates = slots.map((s, i) => people.map((_, pi) => pi).filter((pi) => works(people[pi], s.position) && !blocks[pi][i]));

  /** How good a person's week is; lower is better. Minimum hours first, then even shares, rest and main position. */
  const strain = (p: Person) => {
    const all = taken(p);
    const h = all.reduce((t, b) => t + b.minutes, 0);
    const room = Math.max(Number.isFinite(p.capMinutes) ? p.capMinutes : ctx.overtimeAfter * 60, 60);
    let c = (h * h) / room / 60 + (Math.max(p.minMinutes - h, 0) / 60) * 6;
    const line = [...all, ...p.nearby].sort((a, b) => a.from - b.from);
    for (let i = 1; i < line.length; i++) if (line[i].date !== line[i - 1].date && line[i].from - line[i - 1].to < REST) c += 12;
    for (const i of p.mine) if (slots[i].position && !sameName(p.staff.jobTitle, slots[i].position)) c += 3;
    return c;
  };
  const added = (pi: number, i: number) => {
    const p = people[pi];
    const before = strain(p);
    p.mine.add(i);
    const after = strain(p);
    p.mine.delete(i);
    return after - before;
  };
  const best = (i: number) => {
    let pick: number | null = null;
    let low = Infinity;
    for (const pi of candidates[i]) {
      if (block(pi, i)) continue;
      const c = added(pi, i);
      if (c < low - 1e-9) {
        low = c;
        pick = pi;
      }
    }
    return pick;
  };

  // Hardest shifts first, so the only baker isn't used up on the register.
  const todo = order.filter((i) => owner[i] === null).sort((a, b) => candidates[a].length - candidates[b].length || items[a].from - items[b].from || a - b);
  for (const i of todo) {
    const pi = best(i);
    if (pi !== null) give(pi, i);
  }

  // Still open: see if moving someone's other shift to a teammate frees them up.
  const free = (i: number, depth: number, seen: Set<number>): boolean => {
    const pick = best(i);
    if (pick !== null) {
      give(pick, i);
      return true;
    }
    if (depth === 0) return false;
    seen.add(i);
    for (const pi of candidates[i]) {
      for (const j of [...people[pi].mine]) {
        if (kept.has(j) || seen.has(j)) continue;
        take(j);
        if (!block(pi, i)) {
          give(pi, i);
          if (free(j, depth - 1, seen)) return true;
          take(i);
        }
        give(pi, j);
      }
    }
    return false;
  };
  for (const i of todo) if (owner[i] === null) free(i, 3, new Set());

  // Even things out: hand shifts over or trade them while it makes the week better.
  const movable = todo.filter((i) => owner[i] !== null);
  for (let pass = 0; pass < 20; pass++) {
    let changed = false;
    for (const i of movable) {
      const from = owner[i]!;
      const before = strain(people[from]);
      take(i);
      const saved = before - strain(people[from]);
      const to = best(i);
      if (to !== null && to !== from && added(to, i) < saved - 1e-6) {
        give(to, i);
        changed = true;
      } else give(from, i);
    }
    for (let x = 0; x < movable.length; x++) {
      for (let y = x + 1; y < movable.length; y++) {
        const [i, j] = [movable[x], movable[y]];
        const [a, b] = [owner[i]!, owner[j]!];
        if (a === b || !candidates[j].includes(a) || !candidates[i].includes(b)) continue;
        const before = strain(people[a]) + strain(people[b]);
        take(i);
        take(j);
        if (!block(a, j) && !block(b, i)) {
          give(a, j);
          give(b, i);
          if (strain(people[a]) + strain(people[b]) < before - 1e-6) {
            changed = true;
            continue;
          }
          take(i);
          take(j);
        }
        give(a, i);
        give(b, j);
      }
    }
    if (!changed) break;
  }

  return slots.map((slot, i) => {
    const pi = owner[i];
    const reasons: string[] = [];
    if (lost.has(i)) reasons.push(`${lost.get(i)}: ${slot.preferred}`);
    if (pi === null) {
      const team = people.map((_, k) => k).filter((k) => works(people[k], slot.position) && !isPreferred(people[k], i));
      if (!team.length) reasons.push(slot.position ? `${lost.has(i) ? "Nobody else" : "Nobody on the roster"} is set up as ${slot.position}` : "Nobody else is on the roster");
      const by = new Map<string, string[]>();
      for (const k of team) {
        const why = block(k, i);
        if (why) by.set(why, [...(by.get(why) ?? []), people[k].staff.name]);
      }
      for (const [why, names] of by) reasons.push(`${why}: ${names.join(", ")}`);
    }
    // Someone else's personal shift note doesn't belong on a different person's shift.
    const same = pi !== null && isPreferred(people[pi], i);
    return { slot: same || !slot.preferred ? slot : { ...slot, notes: null }, name: pi === null ? null : people[pi].staff.name, reasons };
  });
}

/** "Baker 5a–1p". */
export function slotLabel(s: Slot) {
  return `${s.position ?? "Shift"} ${shortRange(s.startTime, s.endTime)}`;
}
