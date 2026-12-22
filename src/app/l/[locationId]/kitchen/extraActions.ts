"use server";
import { ALERT_KINDS } from "@/domain/ops";
import {
  addChecklistTasks,
  addLogEntry,
  deleteLogEntry,
  loadStarterChecklists,
  logCalibration,
  removeChecklistTask,
  saveChecklist,
  saveEndOfDay,
  saveHiddenFeatures,
  saveMutedAlerts,
  saveOrderItem,
  saveOrderSheet,
  setTaskDone,
  signTempLog,
} from "@/server/services/kitchen";
import { assignChecklists, assignEmployeeChecklists } from "@/server/services/checklistAssignments";
import { saveTempChecks } from "@/server/services/ops";
import { AppError } from "@/server/errors";
import { run, str } from "./run";

// Settings -------------------------------------------------------------------

export async function saveTempChecksAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const labels = f.getAll("label").map(String);
    const times = f.getAll("time").map(String);
    await saveTempChecks(db, ctx, labels.map((label, i) => ({ label, time: times[i] ?? "" })), Number(str(f, "lateAfterMinutes") || "60"));
    return "Temp checks saved.";
  });
}

export async function saveFeaturesAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await saveHiddenFeatures(db, ctx, f.getAll("show").map(String));
    return "Saved. Hidden sections no longer show on the Kitchen page.";
  });
}

export async function saveAlertsAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await saveMutedAlerts(db, ctx, ALERT_KINDS.map((a) => a.key), f.getAll("alert").map(String));
    return "Alert settings saved.";
  });
}

// Temp log sign-off and calibration ------------------------------------------

export async function signTempLogAction(locationId: string, date: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await signTempLog(db, ctx, date, str(f, "initials"), str(f, "note"));
    return "Temp log signed off.";
  });
}

export async function logCalibrationAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const passed = await logCalibration(db, ctx, {
      thermometer: str(f, "thermometer"),
      method: str(f, "method"),
      readingF: str(f, "readingF"),
      correctiveAction: str(f, "correctiveAction"),
      initials: str(f, "initials"),
    });
    return passed ? "Calibration logged: thermometer is accurate." : "Calibration logged as failed, with your corrective action.";
  });
}

// Order guide ----------------------------------------------------------------

export async function saveOrderItemAction(locationId: string, id: string | null, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await saveOrderItem(db, ctx, id, {
      name: str(f, "name"),
      vendor: str(f, "vendor"),
      unit: str(f, "unit"),
      par: str(f, "par"),
      storageArea: str(f, "storageArea"),
      active: id ? f.get("active") === "on" : true,
    });
    return id ? "Saved." : `Added ${str(f, "name").trim()}.`;
  });
}

export async function saveOrderSheetAction(locationId: string, date: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const ids = f.getAll("itemId").map(String);
    const onHand = f.getAll("onHand").map(String);
    const orderQty = f.getAll("orderQty").map(String);
    const n = await saveOrderSheet(db, ctx, date, ids.map((itemId, i) => ({ itemId, onHand: onHand[i] ?? "", orderQty: orderQty[i] ?? "" })));
    return n ? `Order guide saved (${n} line${n === 1 ? "" : "s"} changed).` : "Nothing changed.";
  });
}

// Checklists -----------------------------------------------------------------

export async function saveChecklistAction(locationId: string, id: string | null, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await saveChecklist(db, ctx, id, {
      name: str(f, "name"),
      shift: str(f, "shift"),
      position: str(f, "position"),
      dueTime: str(f, "dueTime"),
      active: id ? f.get("active") === "on" : true,
      tasks: str(f, "tasks"),
    });
    return id ? "Saved." : `Added the ${str(f, "name").trim()} checklist.`;
  });
}

export async function loadStarterChecklistsAction(locationId: string) {
  return run(locationId, async ({ db, ctx }) => {
    const n = await loadStarterChecklists(db, ctx);
    return n ? `Added ${n} starter checklists. Edit or remove any task to fit your store.` : "The starter checklists are already loaded.";
  });
}

export async function addTasksAction(locationId: string, checklistId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const n = await addChecklistTasks(db, ctx, checklistId, str(f, "tasks"));
    return `Added ${n} task${n === 1 ? "" : "s"}.`;
  });
}

export async function removeTaskAction(locationId: string, taskId: string) {
  return run(locationId, async ({ db, ctx }) => {
    await removeChecklistTask(db, ctx, taskId);
    return "Removed.";
  });
}

export async function setTaskDoneAction(locationId: string, taskId: string, done: boolean, initials: string) {
  return run(locationId, async ({ db, ctx }) => {
    await setTaskDone(db, ctx, taskId, done, initials);
    return done ? "Done." : "Unchecked.";
  });
}

/** The checklists ticked on an assign form. Empty when the person should see every checklist. */
function pickedChecklists(f: FormData) {
  if (str(f, "mode") !== "only") return [];
  const ids = f.getAll("checklistId").map(String);
  if (ids.length === 0) throw new AppError("bad_request", "Tick at least one checklist, or choose every checklist.");
  return ids;
}

const assignedMessage = (name: string, n: number) =>
  n ? `Saved. ${name} is assigned ${n} checklist${n === 1 ? "" : "s"}.` : `Saved. ${name} sees every checklist and picks by shift and position.`;

/** From a person's Team page. */
export async function assignChecklistsAction(locationId: string, userId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const ids = pickedChecklists(f);
    return assignedMessage((await assignChecklists(db, ctx, userId, ids)).name, ids.length);
  });
}

/** From an employee's page in the schedule, which also matches them to their login. */
export async function assignEmployeeChecklistsAction(locationId: string, staffId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const userId = str(f, "userId") || null;
    const ids = userId ? pickedChecklists(f) : [];
    const login = await assignEmployeeChecklists(db, ctx, staffId, userId, ids);
    return login ? assignedMessage(login.name, ids.length) : "Saved. This employee isn't matched to a login.";
  });
}

// Manager log ----------------------------------------------------------------

export async function addLogEntryAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await addLogEntry(db, ctx, { category: str(f, "category"), body: str(f, "body"), initials: str(f, "initials") });
    return "Added to the log.";
  });
}

export async function deleteLogEntryAction(locationId: string, id: string) {
  return run(locationId, async ({ db, ctx }) => {
    await deleteLogEntry(db, ctx, id);
    return "Deleted.";
  });
}

// End of day -----------------------------------------------------------------

export async function saveEndOfDayAction(locationId: string, date: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const sign = str(f, "intent") === "sign";
    await saveEndOfDay(db, ctx, date, { cashOverShort: str(f, "cashOverShort"), deposit: str(f, "deposit"), notes: str(f, "notes"), initials: str(f, "initials") }, sign);
    return sign ? "End of day signed." : "Saved.";
  });
}
