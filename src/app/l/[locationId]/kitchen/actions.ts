"use server";
import {
  decideRequest,
  deleteBudgetItem,
  deleteWaste,
  logReadings,
  addCheckpointItems,
  addCheckpoints,
  logWaste,
  moveCheckpoint,
  saveBudgetItem,
  saveCheckpoint,
  savePrepSettings,
  submitRequest,
  getKitchenSettings,
  withdrawRequest,
} from "@/server/services/ops";
import { addPrepSheetItems, createPrepSheet, prepSheetExtras, removePrepSheetItem, savePrepCounts, savePrepItemRule, savePrepSheetItems, setPrepMade } from "@/server/services/prepSheets";
import { isAppError } from "@/server/errors";
import { requireLocationCtx } from "@/server/session";
import { KitchenResult, run, str } from "./run";

export type { KitchenResult } from "./run";

// Temp logs ------------------------------------------------------------------

export async function saveCheckpointAction(locationId: string, id: string | null, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const input = {
      name: str(f, "name"),
      station: str(f, "station"),
      instructions: str(f, "instructions"),
      kind: str(f, "kind"),
      minF: str(f, "minF"),
      maxF: str(f, "maxF"),
      active: id ? f.get("active") === "on" : true,
      rounds: f.getAll("rounds").map(Number),
    };
    if (id) {
      await saveCheckpoint(db, ctx, id, input);
      return "Saved.";
    }
    const n = await addCheckpointItems(db, ctx, input);
    return n === 1 ? "Added 1 item." : `Added ${n} items.`;
  });
}

export async function logReadingsAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const ids = f.getAll("checkpointId").map(String);
    const temps = f.getAll("tempF").map(String);
    const actions = f.getAll("correctiveAction").map(String);
    const r = await logReadings(db, ctx, Number(str(f, "round")), ids.map((checkpointId, i) => ({ checkpointId, tempF: temps[i] ?? "", correctiveAction: actions[i] })), str(f, "initials"));
    const bad = r.filter((x) => !x.inRange).length;
    const { checks } = await getKitchenSettings(db, ctx);
    return `${checks.find((x) => String(x.round) === str(f, "round"))?.label ?? "Temp"} check saved: ${r.length} reading${r.length === 1 ? "" : "s"}${bad ? `, ${bad} out of range with a corrective action` : ", all in range"}.`;
  });
}

export async function addCheckpointsAction(locationId: string, _p: unknown, f: FormData) {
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

// Waste ----------------------------------------------------------------------

export async function logWasteAction(locationId: string, _p: unknown, f: FormData) {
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

export async function submitRequestAction(locationId: string, _p: unknown, f: FormData) {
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

// Prep sheet -----------------------------------------------------------------

export async function savePrepSettingsAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await savePrepSettings(db, ctx, { countAt: str(f, "countAt"), coverUntil: str(f, "coverUntil"), coverShare: str(f, "coverShare"), cushionPct: str(f, "cushionPct") });
    return "Estimate settings saved.";
  });
}

export async function createPrepSheetAction(locationId: string, date: string) {
  return run(locationId, async ({ db, ctx }) => {
    await createPrepSheet(db, ctx, date);
    return "Prep sheet ready. Enter what you have on hand.";
  });
}

export async function savePrepCountsAction(locationId: string, date: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const ids = f.getAll("lineId").map(String);
    const onHand = f.getAll("onHand").map(String);
    await savePrepCounts(db, ctx, date, ids.map((lineId, i) => ({ lineId, onHand: onHand[i] ?? "" })), str(f, "initials"));
    return "Counts saved.";
  });
}

export async function savePrepSheetItemsAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const n = await savePrepSheetItems(db, ctx, f.getAll("listed").map(String), f.getAll("shown").map(String));
    return `Saved. Every new prep sheet starts with ${n === 1 ? "this item" : `these ${n} items`}.`;
  });
}

export async function savePrepItemRuleAction(locationId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    const kept = await savePrepItemRule(db, ctx, str(f, "nodeKey"), {
      cover: str(f, "cover"),
      coverShare: str(f, "coverShare"),
      packQuantity: str(f, "packQuantity"),
      packUnit: str(f, "packUnit"),
      packLabel: str(f, "packLabel"),
      maxNeed: str(f, "maxNeed"),
      minNeed: str(f, "minNeed"),
      minNeedWeekend: str(f, "minNeedWeekend"),
      fixedNeed: str(f, "fixedNeed"),
      shelfLifeHours: str(f, "shelfLifeHours"),
    });
    return kept ? "Rule saved. Today's and tomorrow's sheets are updated." : "Rule removed. The item follows the store settings again.";
  });
}

export interface ExtraItem {
  key: string;
  name: string;
  group: string;
  unit: string;
}

/** Loaded when "Add items" is opened, since working out the list reads six weeks of sales. */
export async function prepExtrasAction(locationId: string, date: string): Promise<{ items: ExtraItem[] } | { error: string }> {
  const { ctx, db } = await requireLocationCtx(locationId);
  try {
    return { items: await prepSheetExtras(db, ctx, date) };
  } catch (e) {
    if (isAppError(e)) return { error: e.message };
    throw e;
  }
}

export async function addPrepItemsAction(locationId: string, date: string, keys: string[]): Promise<KitchenResult> {
  return run(locationId, async ({ db, ctx }) => {
    const n = await addPrepSheetItems(db, ctx, date, keys);
    return `Added ${n} item${n === 1 ? "" : "s"} to this day's sheet.`;
  });
}

export async function removePrepItemAction(locationId: string, date: string, lineId: string): Promise<KitchenResult> {
  return run(locationId, async ({ db, ctx }) => {
    await removePrepSheetItem(db, ctx, date, lineId);
    return "Removed.";
  });
}

export async function savePrepMadeAction(locationId: string, date: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await setPrepMade(db, ctx, date, f.getAll("made").map(String));
    return "Saved.";
  });
}

// Budget ---------------------------------------------------------------------

export async function saveBudgetItemAction(locationId: string, id: string | null, _p: unknown, f: FormData) {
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
