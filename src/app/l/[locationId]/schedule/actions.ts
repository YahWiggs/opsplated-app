"use server";
import { decideRequest, submitRequest, withdrawRequest } from "@/server/services/ops";
import { deleteAvailability, saveAvailability, setSalesEstimate, type AvailabilityDayInput } from "@/server/services/kitchen";
import {
  clearWeek,
  copyWeek,
  deleteDayNote,
  deleteScheduleShift,
  moveScheduleShift,
  publishWeek,
  saveDayNote,
  saveScheduleSettings,
  saveScheduleShift,
  saveStaffProfile,
  saveWeekNote,
  setRosterActive,
} from "@/server/services/schedule";
import { run, str } from "../kitchen/run";

export type { KitchenResult as ScheduleResult } from "../kitchen/run";

// Shifts ----------------------------------------------------------------------

export interface ShiftInput {
  employeeName: string;
  position: string;
  shiftDate: string;
  startTime: string;
  endTime: string;
  breakMinutes: string;
  notes: string;
}

export async function saveShiftAction(locationId: string, id: string | null, input: ShiftInput) {
  return run(locationId, async ({ db, ctx }) => {
    await saveScheduleShift(db, ctx, id, { ...input });
    const who = input.employeeName.trim() || "an open shift";
    return id ? "Shift saved." : `Added ${who === "an open shift" ? who : `a shift for ${who}`}.`;
  });
}

export async function moveShiftAction(locationId: string, id: string, employeeName: string | null, shiftDate: string, copy: boolean) {
  return run(locationId, async ({ db, ctx }) => {
    await moveScheduleShift(db, ctx, id, { employeeName, shiftDate }, copy);
    return copy ? "Shift copied." : "Shift moved.";
  });
}

export async function deleteShiftAction(locationId: string, id: string) {
  return run(locationId, async ({ db, ctx }) => {
    await deleteScheduleShift(db, ctx, id);
    return "Shift removed.";
  });
}

export async function copyWeekAction(locationId: string, weekStart: string) {
  return run(locationId, async ({ db, ctx }) => {
    const n = await copyWeek(db, ctx, weekStart);
    return `Copied ${n} shift${n === 1 ? "" : "s"} from last week.`;
  });
}

export async function clearWeekAction(locationId: string, weekStart: string) {
  return run(locationId, async ({ db, ctx }) => {
    const n = await clearWeek(db, ctx, weekStart);
    return `Removed ${n} shift${n === 1 ? "" : "s"}.`;
  });
}

export async function publishWeekAction(locationId: string, weekStart: string, publish: boolean) {
  return run(locationId, async ({ db, ctx }) => {
    await publishWeek(db, ctx, weekStart, publish);
    return publish ? "Posted. The team can see this week now." : "Taken down. Only managers can see this week.";
  });
}

export async function saveWeekNoteAction(locationId: string, weekStart: string, note: string) {
  return run(locationId, async ({ db, ctx }) => {
    await saveWeekNote(db, ctx, weekStart, note);
    return "Week note saved.";
  });
}

// Day notes -------------------------------------------------------------------

export interface DayNoteInput {
  noteDate: string;
  kind: string;
  title: string;
  details: string;
  atTime: string;
  headcount: string;
}

export async function saveDayNoteAction(locationId: string, id: string | null, input: DayNoteInput) {
  return run(locationId, async ({ db, ctx }) => {
    await saveDayNote(db, ctx, id, { ...input });
    return id ? "Note saved." : "Note added.";
  });
}

export async function deleteDayNoteAction(locationId: string, id: string) {
  return run(locationId, async ({ db, ctx }) => {
    await deleteDayNote(db, ctx, id);
    return "Note removed.";
  });
}

// Employees -------------------------------------------------------------------

export async function saveStaffAction(locationId: string, id: string | null, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const positions = f.getAll("jobPosition").map(String);
    const rates = f.getAll("jobRate").map(String);
    await saveStaffProfile(db, ctx, id, {
      name: str(f, "name"),
      jobTitle: str(f, "jobTitle"),
      phone: str(f, "phone"),
      email: str(f, "email"),
      hireDate: str(f, "hireDate"),
      minHoursWeek: str(f, "minHoursWeek"),
      maxHoursWeek: str(f, "maxHoursWeek"),
      maxDaysWeek: str(f, "maxDaysWeek"),
      notes: str(f, "notes"),
      payType: f.has("payType") ? str(f, "payType") : undefined,
      salaryAmount: str(f, "salaryAmount"),
      salaryPeriod: str(f, "salaryPeriod"),
      hourlyRate: f.has("hourlyRate") ? str(f, "hourlyRate") : undefined,
      jobs: positions.map((position, i) => ({ position, rate: rates[i] ?? "" })),
    });
    return id ? "Saved." : `Added ${str(f, "name").trim()} to the roster.`;
  });
}

export async function setStaffActiveAction(locationId: string, id: string, active: boolean) {
  return run(locationId, async ({ db, ctx }) => {
    await setRosterActive(db, ctx, id, active);
    return active ? "Back on the roster." : "Moved to inactive. Past shifts and pay stay on file.";
  });
}

export async function saveAvailabilityAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const days: AvailabilityDayInput[] = Array.from({ length: 7 }, (_, d) => ({
      weekday: d,
      mode: (str(f, `mode${d}`) || "any") as AvailabilityDayInput["mode"],
      fromTime: str(f, `from${d}`),
      toTime: str(f, `to${d}`),
    }));
    await saveAvailability(db, ctx, str(f, "employeeName"), days);
    return `Saved availability for ${str(f, "employeeName").trim()}.`;
  });
}

export async function deleteAvailabilityAction(locationId: string, name: string) {
  return run(locationId, async ({ db, ctx }) => {
    await deleteAvailability(db, ctx, name);
    return "Availability cleared.";
  });
}

// Requests --------------------------------------------------------------------

export async function submitRequestAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const allDay = str(f, "allDay") !== "no";
    await submitRequest(db, ctx, {
      employeeName: str(f, "employeeName"),
      kind: str(f, "kind"),
      startDate: str(f, "startDate"),
      endDate: str(f, "endDate"),
      fromTime: allDay ? "" : str(f, "fromTime"),
      toTime: allDay ? "" : str(f, "toTime"),
      shiftId: str(f, "shiftId"),
      coverName: str(f, "coverName"),
      details: str(f, "details"),
    });
    return "Request sent. A manager will approve or deny it.";
  });
}

/** An employee asks to pick up an open shift. A manager approves it like a swap. */
export async function pickUpShiftAction(locationId: string, shiftId: string, name: string) {
  return run(locationId, async ({ db, ctx }) => {
    await submitRequest(db, ctx, { employeeName: name, kind: "shift_swap", shiftId, coverName: name, details: "Wants to pick up this open shift." });
    return "Asked to pick it up. A manager will confirm.";
  });
}

export async function decideRequestAction(locationId: string, id: string, decision: "approved" | "denied", response: string) {
  return run(locationId, async ({ db, ctx }) => {
    await decideRequest(db, ctx, id, decision, response);
    return decision === "approved" ? "Approved." : "Denied.";
  });
}

export async function withdrawRequestAction(locationId: string, id: string) {
  return run(locationId, async ({ db, ctx }) => {
    await withdrawRequest(db, ctx, id);
    return "Withdrawn.";
  });
}

// Settings --------------------------------------------------------------------

export async function saveScheduleSettingsAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const names = f.getAll("posName").map(String);
    const colors = f.getAll("posColor").map(String);
    const labels = f.getAll("presetLabel").map(String);
    const starts = f.getAll("presetStart").map(String);
    const ends = f.getAll("presetEnd").map(String);
    const breaks = f.getAll("presetBreak").map(String);
    const pos = f.getAll("presetPosition").map(String);
    await saveScheduleSettings(db, ctx, {
      positions: names.map((name, i) => ({ name, color: colors[i] ?? "" })),
      presets: labels.map((label, i) => ({ label, start: starts[i] ?? "", end: ends[i] ?? "", breakMinutes: breaks[i] ?? "0", position: pos[i] ?? "" })),
      laborTargetPct: str(f, "laborTargetPct"),
      overtimeAfter: str(f, "overtimeAfter"),
      dayStart: str(f, "dayStart"),
      dayEnd: str(f, "dayEnd"),
    });
    return "Schedule settings saved.";
  });
}

export async function setSalesEstimateAction(locationId: string, date: string, amount: string | null) {
  return run(locationId, async ({ db, ctx }) => {
    await setSalesEstimate(db, ctx, date, amount);
    return amount === null || amount.trim() === "" ? "Back to the forecast for that day." : "Sales estimate saved.";
  });
}
