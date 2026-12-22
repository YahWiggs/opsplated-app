"use server";
import { clockIn, clockOut, deleteTimeEntry, saveTimeEntry, setTimeClock } from "@/server/services/timeClock";
import { run, str } from "../../kitchen/run";

/** No staffId clocks the signed-in person. Someone else's needs ops:manage. */
export async function clockAction(locationId: string, staffId: string | null, way: "in" | "out") {
  return run(locationId, async ({ db, ctx }) => {
    const name = await (way === "in" ? clockIn : clockOut)(db, ctx, staffId);
    return staffId ? `${name} is clocked ${way}.` : `You're clocked ${way}.`;
  });
}

export async function clockInSomeoneAction(locationId: string, _p: unknown, f: FormData) {
  return clockAction(locationId, str(f, "staffId"), "in");
}

export async function saveTimeEntryAction(locationId: string, id: string | null, staffId: string, _p: unknown, f: FormData) {
  return run(locationId, async ({ db, ctx }) => {
    await saveTimeEntry(db, ctx, id, {
      staffId,
      date: str(f, "date"),
      inTime: str(f, "inTime"),
      outTime: str(f, "outTime"),
      breakMinutes: str(f, "breakMinutes"),
      note: str(f, "note"),
    });
    return id ? "Times saved." : "Hours added.";
  });
}

export async function deleteTimeEntryAction(locationId: string, id: string) {
  return run(locationId, async ({ db, ctx }) => {
    await deleteTimeEntry(db, ctx, id);
    return "Removed.";
  });
}

export async function setTimeClockAction(locationId: string, on: boolean) {
  return run(locationId, async ({ db, ctx }) => {
    await setTimeClock(db, ctx, on);
    return on ? "The time clock is on." : "The time clock is off. Hours already recorded are kept.";
  });
}
