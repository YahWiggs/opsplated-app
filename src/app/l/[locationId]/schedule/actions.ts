"use server";
import { linkEmployeeLogin } from "@/server/services/checklistAssignments";
import { submitRequest, withdrawRequest } from "@/server/services/ops";
import { answerSwap, decideRequest, requestSwap, type SwapOutcome } from "@/server/services/shiftSwaps";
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
import { autoFillWeek, saveStaffingNeeds, staffingNeedsFromWeek, undoAutoFill, type AutoFillReport, type AutoFillSource, type StaffingNeedInput } from "@/server/services/autofill";
import type { StaffingNeed } from "@/db/schema";
import { AppError } from "@/server/errors";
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
    const { shifts: n, noLogin } = await copyWeek(db, ctx, weekStart);
    return `Copied ${n} shift${n === 1 ? "" : "s"} from last week.${noLogin.length ? ` Shifts for ${noLogin.join(", ")} came over as open shifts, because they aren't linked to a login.` : ""}`;
  });
}

export async function clearWeekAction(locationId: string, weekStart: string) {
  return run(locationId, async ({ db, ctx }) => {
    const n = await clearWeek(db, ctx, weekStart);
    return `Removed ${n} shift${n === 1 ? "" : "s"}.`;
  });
}

/** Draft the week. The report says what was filled, what was left open and why. */
export async function autoFillWeekAction(locationId: string, weekStart: string, source: AutoFillSource) {
  let report: AutoFillReport | undefined;
  const r = await run(locationId, async ({ db, ctx }) => {
    report = await autoFillWeek(db, ctx, weekStart, source);
    return "Draft ready.";
  });
  return r?.ok ? { ...r, report } : r;
}

export async function undoAutoFillAction(locationId: string, weekStart: string) {
  return run(locationId, async ({ db, ctx }) => {
    const n = await undoAutoFill(db, ctx, weekStart);
    return `Removed ${n} auto-filled shift${n === 1 ? "" : "s"}.`;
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

/** Match an employee to a login from the Employees list. */
export async function linkLoginAction(locationId: string, staffId: string, userId: string) {
  return run(locationId, async ({ db, ctx }) => {
    const login = await linkEmployeeLogin(db, ctx, staffId, userId);
    return `Linked to ${login.name}.`;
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
      details: str(f, "details"),
    });
    return "Request sent. A manager will approve or deny it.";
  });
}

function outcome(o: SwapOutcome, done: string): string {
  if (o.state === "done") return done;
  if (o.state === "asked") return `${o.cover} has been asked. ${o.thenManager ? "Once they say yes, a manager approves it." : "The schedule updates when they say yes."}`;
  return o.reasons.length ? `Sent to a manager, because: ${o.reasons.join("; ")}.` : "Sent to a manager to approve.";
}

/** Give a shift away, trade it, or offer it to anyone. */
export async function requestSwapAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const mode = str(f, "mode");
    const cover = mode === "open" ? "" : str(f, "coverName");
    if (mode !== "open" && !cover.trim()) throw new AppError("bad_request", "Pick who's taking the shift.");
    if (mode === "trade" && !str(f, "tradeShiftId")) throw new AppError("bad_request", "Pick which shift you'd take in return.");
    const o = await requestSwap(db, ctx, {
      employeeName: str(f, "employeeName"),
      shiftId: str(f, "shiftId"),
      coverName: cover,
      tradeShiftId: mode === "trade" ? str(f, "tradeShiftId") : "",
      details: str(f, "details"),
    });
    return outcome(o, mode === "open" ? "Done. It's an open shift now." : mode === "trade" ? "Done. The shifts are swapped on the schedule." : `Done. ${cover} has the shift now.`);
  });
}

/** The person asked to take a shift says yes or no. */
export async function answerSwapAction(locationId: string, id: string, yes: boolean) {
  return run(locationId, async ({ db, ctx }) => {
    const o = await answerSwap(db, ctx, id, yes);
    return o.state === "declined" ? "OK, we'll let them know." : outcome(o, "Done. The schedule is updated.");
  });
}

/** An employee asks for an open shift. */
export async function pickUpShiftAction(locationId: string, shiftId: string, name: string) {
  return run(locationId, async ({ db, ctx }) => outcome(await requestSwap(db, ctx, { employeeName: name, shiftId, coverName: name }), "It's yours. The schedule is updated."));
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

// Staffing needs --------------------------------------------------------------

export async function saveStaffingNeedsAction(locationId: string, needs: StaffingNeedInput[]) {
  return run(locationId, async ({ db, ctx }) => {
    await saveStaffingNeeds(db, ctx, needs);
    return "Staffing needs saved.";
  });
}

export async function readStaffingFromWeekAction(locationId: string, week: string) {
  let needs: StaffingNeed[] | undefined;
  const r = await run(locationId, async ({ db, ctx }) => {
    needs = await staffingNeedsFromWeek(db, ctx, week);
    return "Filled in from that week. Check the numbers, then save.";
  });
  return r?.ok ? { ...r, needs } : r;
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
      swapNeedsApproval: str(f, "swapNeedsApproval") !== "no",
      requireLogin: str(f, "requireLogin") === "yes",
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
