import { and, eq, gt, gte, lte } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { locations, salesEstimates } from "@/db/schema";
import { bakerOffAfter, closedReason, prepDays } from "@/domain/closures";
import { addDays } from "@/domain/sales/sales";
import type { LocationContext } from "../access";

/**
 * The store's closed days in [from, to], with why ("Christmas Day"). A day the manager typed a
 * sales estimate above $0 for counts as open: they're opening on a day they usually close.
 */
export async function closedDays(db: DbOrTx, ctx: LocationContext, from: string, to: string): Promise<Map<string, string>> {
  const [loc] = await db
    .select({ storeHours: locations.storeHours, closedHolidays: locations.closedHolidays, closedDates: locations.closedDates })
    .from(locations)
    .where(eq(locations.id, ctx.locationId));
  const out = new Map<string, string>();
  if (!loc) return out;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const reason = closedReason(loc, d);
    if (reason) out.set(d, reason);
  }
  if (!out.size) return out;
  const opening = await db
    .select({ date: salesEstimates.estimateDate })
    .from(salesEstimates)
    .where(and(eq(salesEstimates.locationId, ctx.locationId), gte(salesEstimates.estimateDate, from), lte(salesEstimates.estimateDate, to), gt(salesEstimates.amount, "0")));
  for (const o of opening) out.delete(o.date);
  return out;
}

/** Which days a prep sheet for `date` covers, given the store's closed days. */
export async function prepDaysFor(db: DbOrTx, ctx: LocationContext, date: string) {
  const closed = await closedDays(db, ctx, date, addDays(date, 2));
  return prepDays(date, (d) => closed.has(d));
}

/** What bread has to last through when the baker is off the day after `date`. */
export async function bakerOffFor(db: DbOrTx, ctx: LocationContext, date: string) {
  const closed = await closedDays(db, ctx, addDays(date, 1), addDays(date, 3));
  return bakerOffAfter(date, (d) => closed.has(d));
}
