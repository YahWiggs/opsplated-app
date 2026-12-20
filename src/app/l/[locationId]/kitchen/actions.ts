"use server";
import { refresh } from "next/cache";
import { TEMP_ROUNDS } from "@/domain/ops";
import { isAppError } from "@/server/errors";
import {
  copyPreviousWeek,
  decideRequest,
  deleteBudgetItem,
  deleteShift,
  deleteWaste,
  logReadings,
  addCheckpoints,
  logWaste,
  moveCheckpoint,
  saveBudgetItem,
  saveCheckpoint,
  savePrepChart,
  savePrepItem,
  saveShift,
  submitRequest,
  withdrawRequest,
} from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";

export type KitchenResult = { ok: true; message: string } | { ok: false; message: string } | null;

function fail(e: unknown): KitchenResult {
  if (isAppError(e)) return { ok: false, message: e.message };
  throw e;
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v : "";
};

async function run(locationId: string, fn: (a: Awaited<ReturnType<typeof requireLocationCtx>>) => Promise<string>): Promise<KitchenResult> {
  const a = await requireLocationCtx(locationId);
  try {
    const message = await fn(a);
    refresh();
    return { ok: true, message };
  } catch (e) {
    return fail(e);
  }
}

// Temp logs ------------------------------------------------------------------

export async function saveCheckpointAction(locationId: string, id: string | null, _p: KitchenResult, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await saveCheckpoint(db, ctx, id, {
      name: str(f, "name"),
      station: str(f, "station"),
      instructions: str(f, "instructions"),
      kind: str(f, "kind"),
      minF: str(f, "minF"),
      maxF: str(f, "maxF"),
      active: id ? f.get("active") === "on" : true,
    });
    return id ? "Saved." : `Added ${str(f, "name").trim()}.`;
  });
}

export async function logReadingsAction(locationId: string, _p: KitchenResult, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const ids = f.getAll("checkpointId").map(String);
    const temps = f.getAll("tempF").map(String);
    const actions = f.getAll("correctiveAction").map(String);
    const r = await logReadings(db, ctx, Number(str(f, "round")), ids.map((checkpointId, i) => ({ checkpointId, tempF: temps[i] ?? "", correctiveAction: actions[i] })), str(f, "initials"));
    const bad = r.filter((x) => !x.inRange).length;
    return `${TEMP_ROUNDS.find((x) => String(x.round) === str(f, "round"))?.label ?? "Temp"} check saved: ${r.length} reading${r.length === 1 ? "" : "s"}${bad ? `, ${bad} out of range with a corrective action` : ", all in range"}.`;
  });
}

export async function addCheckpointsAction(locationId: string, _p: KitchenResult, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const n = await addCheckpoints(db, ctx, str(f, "lines"), str(f, "kind"));
    return `Added ${n} item${n === 1 ? "" : "s"}. Check the safe ranges and order below.`;
  });
}

export async function moveCheckpointAction(locationId: string, id: string, direction: "up" | "down") {
  return run(locationId, async ({ db, ctx }) => {
    await moveCheckpoint(db, ctx, id, direction);
    return "Moved.";
  });
}

// Schedule -------------------------------------------------------------------

function shiftFrom(f: FormData) {
  return {
    employeeName: str(f, "employeeName"),
    position: str(f, "position"),
    shiftDate: str(f, "shiftDate"),
    startTime: str(f, "startTime"),
    endTime: str(f, "endTime"),
    breakMinutes: str(f, "breakMinutes") || "0",
    notes: str(f, "notes"),
  };
}

export async function saveShiftAction(locationId: string, id: string | null, _p: KitchenResult, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await saveShift(db, ctx, id, shiftFrom(f));
    return id ? "Shift saved." : `Added a shift for ${str(f, "employeeName").trim()}.`;
  });
}

export async function deleteShiftAction(locationId: string, id: string) {
  return run(locationId, async ({ db, ctx }) => {
    await deleteShift(db, ctx, id);
    return "Shift deleted.";
  });
}

export async function copyWeekAction(locationId: string, weekStart: string) {
  return run(locationId, async ({ db, ctx }) => {
    const n = await copyPreviousWeek(db, ctx, weekStart);
    return `Copied ${n} shift${n === 1 ? "" : "s"} from last week.`;
  });
}

// Waste ----------------------------------------------------------------------

export async function logWasteAction(locationId: string, _p: KitchenResult, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await logWaste(db, ctx, {
      businessDate: str(f, "businessDate"),
      item: str(f, "item"),
      quantity: str(f, "quantity"),
      unit: str(f, "unit"),
      reason: str(f, "reason"),
      estimatedCost: str(f, "estimatedCost"),
      notes: str(f, "notes"),
    });
    return `Logged ${str(f, "quantity")} ${str(f, "unit")} of ${str(f, "item").trim()}.`;
  });
}

export async function deleteWasteAction(locationId: string, id: string) {
  return run(locationId, async ({ db, ctx }) => {
    await deleteWaste(db, ctx, id);
    return "Entry deleted.";
  });
}

// Employee requests ----------------------------------------------------------

export async function submitRequestAction(locationId: string, _p: KitchenResult, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await submitRequest(db, ctx, { employeeName: str(f, "employeeName"), kind: str(f, "kind"), startDate: str(f, "startDate"), endDate: str(f, "endDate"), details: str(f, "details") });
    return "Request sent. A manager will approve or deny it here.";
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

// Prep chart -----------------------------------------------------------------

export async function savePrepItemAction(locationId: string, id: string | null, _p: KitchenResult, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await savePrepItem(db, ctx, id, {
      name: str(f, "name"),
      unit: str(f, "unit"),
      station: str(f, "station"),
      shelfLifeDays: str(f, "shelfLifeDays"),
      active: id ? f.get("active") === "on" : true,
      pars: f.getAll("par").map(String),
    });
    return id ? "Saved." : `Added ${str(f, "name").trim()}.`;
  });
}

export async function savePrepChartAction(locationId: string, date: string, _p: KitchenResult, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const ids = f.getAll("prepItemId").map(String);
    const onHand = f.getAll("onHand").map(String);
    const prepped = f.getAll("prepped").map(String);
    const done = new Set(f.getAll("done").map(String));
    await savePrepChart(
      db,
      ctx,
      date,
      ids.map((prepItemId, i) => ({ prepItemId, onHand: onHand[i] ?? "", prepped: prepped[i] ?? "", done: done.has(prepItemId) })),
      str(f, "initials"),
    );
    return "Prep chart saved.";
  });
}

// Budget ---------------------------------------------------------------------

export async function saveBudgetItemAction(locationId: string, id: string | null, _p: KitchenResult, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await saveBudgetItem(db, ctx, id, {
      title: str(f, "title"),
      category: str(f, "category"),
      priority: str(f, "priority"),
      status: str(f, "status") || "planned",
      estimatedCost: str(f, "estimatedCost"),
      actualCost: str(f, "actualCost"),
      targetDate: str(f, "targetDate"),
      purchasedOn: str(f, "purchasedOn"),
      vendor: str(f, "vendor"),
      notes: str(f, "notes"),
    });
    return id ? "Saved." : `Added ${str(f, "title").trim()}.`;
  });
}

export async function deleteBudgetItemAction(locationId: string, id: string) {
  return run(locationId, async ({ db, ctx }) => {
    await deleteBudgetItem(db, ctx, id);
    return "Deleted.";
  });
}
