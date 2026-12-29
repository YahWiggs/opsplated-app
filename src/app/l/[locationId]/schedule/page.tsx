import type { Metadata } from "next";
import { can } from "@/server/access";
import { getStaffingNeeds, pastWeeks } from "@/server/services/autofill";
import { locationToday } from "@/server/services/ops";
import { canSeeSchedule, schedulable, scheduleWeekData } from "@/server/services/schedule";
import { isPickUp, requestsWaiting, scheduleName } from "@/server/services/shiftSwaps";
import { requireLocationCtx } from "@/server/session";
import { redirect } from "next/navigation";
import { dayOfWeek, startOfWeek } from "@/domain/calendar";
import { D } from "@/domain/money";
import { shiftHours } from "@/domain/ops";
import { costByDay, laborPct, personWarnings, sameName, shiftWarnings, shortRange, timeOffHits, weekByPerson, withPayrollTax, type StaffLike } from "@/domain/schedule";
import { addDays } from "@/domain/sales/sales";
import type { BoardData, BoardPerson } from "./boardTypes";
import { WeekBoard } from "./WeekBoard";

export const metadata: Metadata = { title: "Schedule" };

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const n2 = (d: { toFixed: (n: number) => string } | null) => (d === null ? null : Number(d.toFixed(2)));

export default async function SchedulePage({ params, searchParams }: PageProps<"/l/[locationId]/schedule">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:schedule", "kitchen:requests", "ops:manage"]);
  if (!canSeeSchedule(ctx)) redirect(`/l/${locationId}/schedule/requests`);
  const { loc, today, weekStart: thisWeek } = await locationToday(db, ctx);
  const weekStart = typeof sp.week === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.week) ? startOfWeek(sp.week, loc.weekStart) : thisWeek;
  const data = await scheduleWeekData(db, ctx, weekStart);
  const { settings, roster, shifts } = data;
  const manage = can(ctx, "ops:manage");
  const showPay = can(ctx, "labor:read");
  const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  const staff: StaffLike[] = roster.map((r) => ({ name: r.name, hourlyRate: r.hourlyRate, weeklySalary: r.weeklySalary, hireDate: r.hireDate, jobs: r.jobs, minHoursWeek: r.minHoursWeek, maxHoursWeek: r.maxHoursWeek, maxDaysWeek: r.maxDaysWeek }));
  const colorOf = (position: string | null) => settings.positions.find((p) => position && p.name.toLowerCase() === position.toLowerCase())?.color ?? "#5b7083";
  const avail = data.availability.map((a) => ({ employeeName: a.employeeName, weekday: a.weekday, unavailable: a.unavailable, fromTime: a.fromTime, toTime: a.toTime }));
  const timeOff = data.timeOff.map((t) => ({ employeeName: t.employeeName, startDate: t.startDate, endDate: t.endDate, fromTime: t.fromTime, toTime: t.toTime, status: t.status }));

  const costed = withPayrollTax(staff, settings.payrollTaxPercent);
  const byPerson = weekByPerson(shifts, costed, settings.overtimeAfter, settings.overtimeRate);
  const byDay = costByDay(shifts, costed, settings.overtimeAfter, settings.overtimeRate);

  // Rows: everyone on the roster (by position, then name), then anyone scheduled who isn't on it.
  const posOrder = (p: string | null) => {
    const i = settings.positions.findIndex((x) => p && x.name.toLowerCase() === p.toLowerCase());
    return i < 0 ? 999 : i;
  };
  const names: { name: string; position: string | null; onRoster: boolean }[] = roster
    .map((r) => ({ name: r.name, position: r.jobTitle, onRoster: true }))
    .sort((a, b) => posOrder(a.position) - posOrder(b.position) || a.name.localeCompare(b.name));
  for (const s of shifts) {
    if (s.employeeName && !names.some((x) => sameName(x.name, s.employeeName))) names.push({ name: s.employeeName, position: s.position, onRoster: false });
  }

  const ok = await schedulable(db, ctx);
  const people: BoardPerson[] = names.map(({ name, position, onRoster }) => {
    const w = byPerson.get(name.toLowerCase());
    const r = roster.find((x) => sameName(x.name, name));
    const dayStatus: BoardPerson["dayStatus"] = {};
    for (const d of dates) {
      const off = timeOff.find((t) => sameName(t.employeeName, name) && timeOffHits(t, d));
      const a = avail.find((x) => sameName(x.employeeName, name) && x.weekday === dayOfWeek(d));
      const part = off?.fromTime && off.toTime ? ` ${shortRange(off.fromTime, off.toTime)}` : "";
      if (off?.status === "approved") dayStatus[d] = { kind: "off", text: `Time off${part}` };
      else if (off) dayStatus[d] = { kind: "asked", text: `Asked off${part}` };
      else if (a?.unavailable) dayStatus[d] = { kind: "unavailable", text: "Can't work" };
      else if (a && (a.fromTime || a.toTime)) dayStatus[d] = { kind: "window", text: `Avail ${shortRange(a.fromTime ?? "00:00", a.toTime ?? "23:59")}` };
    }
    return {
      name,
      position,
      color: colorOf(position),
      onRoster,
      noLogin: manage && !ok(name),
      href: manage && r ? `/l/${locationId}/schedule/employees/${r.id}` : null,
      hours: n2(w?.hours ?? D(0))!,
      overtime: n2(w?.overtimeHours ?? D(0))!,
      cost: showPay ? n2(w ? w.cost : D(0)) : null,
      salaried: showPay && !!r?.weeklySalary,
      minHours: r?.minHoursWeek ? Number(r.minHoursWeek) : null,
      maxHours: r?.maxHoursWeek ? Number(r.maxHoursWeek) : null,
      warnings: manage ? personWarnings(name, shifts, staff, settings.overtimeAfter) : [],
      dayStatus,
    };
  });

  const boardShifts = shifts.map((s) => ({
    id: s.id,
    employeeName: s.employeeName,
    position: s.position,
    shiftDate: s.shiftDate,
    startTime: s.startTime,
    endTime: s.endTime,
    breakMinutes: s.breakMinutes,
    notes: s.notes,
    hours: n2(shiftHours(s.startTime, s.endTime, s.breakMinutes))!,
    color: colorOf(s.position),
    warnings: manage ? shiftWarnings(s, { weekShifts: shifts, staff, availability: avail, timeOff, weekday: dayOfWeek(s.shiftDate), overtimeAfter: settings.overtimeAfter }) : [],
    auto: manage && s.autoFilled,
    upcoming: s.shiftDate >= today,
    swapPending: (() => {
      const r = data.swaps.find((x) => x.shiftId === s.id || x.tradeShiftId === s.id);
      if (!r) return null;
      if (isPickUp(r)) return `${r.employeeName} wants it`;
      if (r.tradeShiftId) return `Trade asked: ${r.employeeName} and ${r.coverName}`;
      return `Swap asked${r.coverName ? ` → ${r.coverName}` : ""}`;
    })(),
  }));

  const days = dates.map((date) => {
    const f = data.forecast.find((x) => x.date === date);
    const sales = f?.actual ? Number(f.actual) : f?.forecast ? Number(f.forecast.toFixed(2)) : null;
    const dayShifts = shifts.filter((s) => s.shiftDate === date && s.employeeName);
    const hours = dayShifts.reduce((t, s) => t + Number(shiftHours(s.startTime, s.endTime, s.breakMinutes).toFixed(2)), 0);
    const c = byDay.get(date);
    const cost = showPay ? (c ? Number(c.cost.toFixed(2)) : 0) : null;
    return {
      date,
      dow: DOW[dayOfWeek(date)],
      label: `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`,
      isToday: date === today,
      hours: Math.round(hours * 100) / 100,
      cost,
      costMissing: showPay ? (c?.missing ?? 0) : 0,
      sales,
      salesIsForecast: !f?.actual && !!f?.forecast,
      salesIsSet: !f?.actual && !!f?.managerSet,
      closed: f?.closed ?? null,
      salesComputed: f?.computed ? Number(f.computed.toFixed(2)) : null,
      laborPct: n2(laborPct(cost, sales)),
    };
  });

  const totalCost = showPay ? days.reduce((t, d) => t + (d.cost ?? 0), 0) : null;
  const totalSales = days.some((d) => d.sales !== null) ? days.reduce((t, d) => t + (d.sales ?? 0), 0) : null;
  const board: BoardData = {
    overtimeRate: settings.overtimeRate,
    payrollTaxPercent: showPay ? Number(settings.payrollTaxPercent) : 0,
    locationId,
    storeName: loc.name,
    weekStart,
    prevWeek: addDays(weekStart, -7),
    nextWeek: addDays(weekStart, 7),
    thisWeek,
    days,
    people,
    shifts: boardShifts,
    notes: data.notes.map((x) => ({ id: x.id, noteDate: x.noteDate, kind: x.kind, title: x.title, details: x.details, atTime: x.atTime, headcount: x.headcount })),
    positions: settings.positions,
    presets: settings.presets,
    totals: {
      hours: Math.round(days.reduce((t, d) => t + d.hours, 0) * 100) / 100,
      cost: totalCost === null ? null : Math.round(totalCost * 100) / 100,
      sales: totalSales,
      laborPct: n2(laborPct(totalCost, totalSales)),
      openShifts: shifts.filter((s) => !s.employeeName).length,
      warnings: boardShifts.reduce((t, s) => t + s.warnings.length, 0) + people.reduce((t, p) => t + p.warnings.length, 0),
    },
    laborTargetPct: showPay && settings.laborTargetPct ? Number(settings.laborTargetPct) : null,
    manage,
    showPay,
    canRequest: can(ctx, "kitchen:requests"),
    askedToCover: (await requestsWaiting(db, ctx)).asked,
    published: data.published,
    publishedAt: data.week?.publishedAt?.toISOString() ?? null,
    changedSincePublish: data.changedSincePublish,
    visible: data.visible,
    weekNote: data.week?.note ?? null,
    myName: await scheduleName(db, ctx),
    rosterNames: roster.map((r) => r.name),
    canSchedule: roster.map((r) => r.name).filter(ok),
    autoFill: manage && dates[6] >= today ? { hasNeeds: (await getStaffingNeeds(db, ctx)).some((n) => n.counts.some((c) => c > 0)), weeks: await pastWeeks(db, ctx, weekStart) } : null,
  };
  return <WeekBoard data={board} />;
}
