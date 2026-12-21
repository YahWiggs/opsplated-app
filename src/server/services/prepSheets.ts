import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db, DbOrTx } from "@/db/client";
import { ingredients, menuItems, prepSheetLines, prepSheets, recipes } from "@/db/schema";
import { buildPrepSheet, HISTORY_WEEKS, SheetNode, toMake } from "@/domain/inventory/prepEstimate";
import { versionOn } from "@/domain/inventory/recipes";
import { defaultDisplayUnit, normalizeUnit, toBase } from "@/domain/inventory/units";
import { D, ZERO } from "@/domain/money";
import { addDays } from "@/domain/sales/sales";
import { LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import { amount, DATE, getKitchenSettings, locationToday, parse } from "./ops";
import { salesNodeUsage } from "./recipes";

/**
 * Prep sheets (like Decision Logic's daily prep sheet): pick a day and create the sheet.
 * It lists every food ingredient, prep recipe and item sold as is, each with the amount
 * needed to last until the cover time (2 pm) the next day, worked out from the product mix
 * of the same weekdays over the past six weeks and the recipes. Staff enter what's on hand
 * and Continue works out what to make. Items left blank are skipped.
 */

const CATEGORY_LABEL: Record<string, string> = { food: "Food", beverage: "Beverages" };

/** Everything that can go on a prep sheet, in the unit it is counted in. */
async function sheetNodes(db: DbOrTx, ctx: LocationContext, date: string, soldKeys: Set<string>, book: Awaited<ReturnType<typeof salesNodeUsage>>["book"]): Promise<SheetNode[]> {
  const org = ctx.organizationId;
  const [ings, recs, items] = await Promise.all([
    db.select().from(ingredients).where(and(eq(ingredients.organizationId, org), eq(ingredients.active, true))),
    db.select().from(recipes).where(and(eq(recipes.organizationId, org), eq(recipes.active, true), eq(recipes.kind, "prep"))),
    db.select({ id: menuItems.id, name: menuItems.name, recipeId: menuItems.recipeId }).from(menuItems).where(and(eq(menuItems.organizationId, org), eq(menuItems.active, true))),
  ]);
  const nodes: SheetNode[] = [];
  for (const i of ings) {
    if (i.category !== "food" && i.category !== "beverage") continue;
    const unit = i.displayUnit ? normalizeUnit(i.displayUnit) : defaultDisplayUnit(i.baseUnit);
    const per = toBase(1, unit, book.ingredients.get(i.id) ?? { baseUnit: i.baseUnit });
    if (!per.ok || per.value.lte(0)) continue;
    nodes.push({ key: `i:${i.id}`, name: i.name, group: i.storageArea?.trim() || CATEGORY_LABEL[i.category] || "Other", unit, perUnit: per.value, whole: i.baseUnit === "each" && unit === "each" });
  }
  // Prep recipes made ahead (dough, buns, chicken salad, tea). Ones that yield a portion are
  // sandwich builds and catering trays made to order, so they stay off the sheet.
  for (const r of recs) {
    const v = versionOn(book, r.id, date);
    if (!v) continue;
    const unit = normalizeUnit(v.yieldUnit);
    if (unit === "portion") continue;
    nodes.push({ key: `r:${r.id}`, name: r.name, group: "Prep recipes", unit, perUnit: D(1), whole: unit === "each" });
  }
  // Items sold as is (cookies, Cinnabons): menu items without a recipe that sold recently.
  for (const m of items) {
    if (m.recipeId || !soldKeys.has(`m:${m.id}`)) continue;
    nodes.push({ key: `m:${m.id}`, name: m.name, group: "Sold as is", unit: "each", perUnit: D(1), whole: true });
  }
  return nodes;
}

export async function getPrepSheet(db: DbOrTx, ctx: LocationContext, date: string) {
  const [sheet] = await db.select().from(prepSheets).where(and(eq(prepSheets.locationId, ctx.locationId), eq(prepSheets.businessDate, date)));
  if (!sheet) return null;
  const lines = await db.select().from(prepSheetLines).where(eq(prepSheetLines.sheetId, sheet.id)).orderBy(asc(prepSheetLines.sortOrder));
  return { sheet, lines };
}

/** Group order: prep recipes first, then ingredient groups A–Z, then items sold as is. */
function groupRank(g: string) {
  return g === "Prep recipes" ? 0 : g === "Sold as is" ? 2 : 1;
}

/**
 * Create (or refresh) the prep sheet for a day. Refreshing recalculates every need from the
 * latest sales and settings and keeps the counts already entered.
 */
export async function createPrepSheet(db: Db, ctx: LocationContext, date: string) {
  requirePermission(ctx, "kitchen:prep");
  parse(DATE, date);
  const { today } = await locationToday(db, ctx);
  if (date > addDays(today, 1)) throw new AppError("bad_request", "Prep sheets can be made for today or tomorrow at the latest.");
  const { prep } = await getKitchenSettings(db, ctx);
  const { usage, book } = await salesNodeUsage(db, ctx, addDays(date, -7 * HISTORY_WEEKS), addDays(date, -1));
  const sold = new Set<string>();
  for (const day of usage.values()) for (const k of day.keys()) if (k.startsWith("m:")) sold.add(k);
  const nodes = await sheetNodes(db, ctx, date, sold, book);
  const built = buildPrepSheet(nodes, date, usage, prep);
  const wholeOf = new Map(nodes.map((n) => [n.key, n.whole]));
  const lines = built.lines.sort((a, b) => groupRank(a.group) - groupRank(b.group) || a.group.localeCompare(b.group) || a.name.localeCompare(b.name));

  return db.transaction(async (tx) => {
    const existing = await getPrepSheet(tx, ctx, date);
    const settings = { countAt: prep.countAt, coverUntil: prep.coverUntil, coverShare: prep.coverShare, cushionPct: prep.cushionPct };
    let sheetId: string;
    const counts = new Map((existing?.lines ?? []).map((l) => [l.nodeKey, l]));
    if (existing) {
      sheetId = existing.sheet.id;
      await tx.update(prepSheets).set({ settings, todayDays: built.todayDays, tomorrowDays: built.tomorrowDays }).where(eq(prepSheets.id, sheetId));
      await tx.delete(prepSheetLines).where(eq(prepSheetLines.sheetId, sheetId));
    } else {
      const [row] = await tx
        .insert(prepSheets)
        .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, businessDate: date, settings, todayDays: built.todayDays, tomorrowDays: built.tomorrowDays, createdBy: ctx.userId })
        .returning({ id: prepSheets.id });
      sheetId = row.id;
    }
    if (lines.length) {
      await tx.insert(prepSheetLines).values(
        lines.map((l, i) => {
          const old = counts.get(l.key);
          const whole = wholeOf.get(l.key) ?? false;
          const onHand = old?.onHand ?? null;
          return {
            organizationId: ctx.organizationId,
            locationId: ctx.locationId,
            sheetId,
            nodeKey: l.key,
            name: l.name,
            groupName: l.group,
            unit: l.unit,
            whole,
            need: l.need.toFixed(6),
            todayAvg: l.todayAvg?.toFixed(6) ?? null,
            tomorrowAvg: l.tomorrowAvg?.toFixed(6) ?? null,
            onHand,
            toMake: toMake(l.need, onHand, whole)?.toFixed(6) ?? null,
            made: old?.made ?? false,
            sortOrder: i,
          };
        }),
      );
    }
    return sheetId;
  });
}

/** Save the on-hand counts and work out what to make. Blank counts are skipped. */
export async function savePrepCounts(db: Db, ctx: LocationContext, date: string, counts: { lineId: string; onHand: string }[], initials: string | null) {
  requirePermission(ctx, "kitchen:prep");
  const found = await getPrepSheet(db, ctx, date);
  if (!found) throw new AppError("not_found", "Create the prep sheet first.");
  const byId = new Map(found.lines.map((l) => [l.id, l]));
  const updates: { id: string; onHand: string | null; toMake: string | null }[] = [];
  for (const c of counts) {
    const line = byId.get(c.lineId);
    if (!line) throw new AppError("not_found", "That item is not on this prep sheet.");
    const onHand = amount(c.onHand, `the count for ${line.name}`, { min: 0 });
    updates.push({ id: line.id, onHand, toMake: toMake(line.need, onHand, line.whole)?.toFixed(6) ?? null });
  }
  await db.transaction(async (tx) => {
    for (const u of updates) {
      const line = byId.get(u.id)!;
      if (line.onHand === u.onHand || (line.onHand !== null && u.onHand !== null && D(line.onHand).eq(u.onHand))) continue;
      await tx.update(prepSheetLines).set({ onHand: u.onHand, toMake: u.toMake, made: u.onHand === null ? false : line.made }).where(eq(prepSheetLines.id, u.id));
    }
    await tx
      .update(prepSheets)
      .set({ status: "counted", countedBy: ctx.userId, countedAt: new Date(), initials: initials?.trim().slice(0, 8) || found.sheet.initials })
      .where(eq(prepSheets.id, found.sheet.id));
  });
}

/** Tick items off as they are made. */
export async function setPrepMade(db: DbOrTx, ctx: LocationContext, date: string, lineIds: string[]) {
  requirePermission(ctx, "kitchen:prep");
  const found = await getPrepSheet(db, ctx, date);
  if (!found) throw new AppError("not_found", "Create the prep sheet first.");
  const made = new Set(lineIds);
  const ids = found.lines.map((l) => l.id);
  if (lineIds.some((id) => !ids.includes(id))) throw new AppError("not_found", "That item is not on this prep sheet.");
  const toSet = found.lines.filter((l) => l.onHand !== null && l.made !== made.has(l.id));
  for (const l of toSet) await db.update(prepSheetLines).set({ made: made.has(l.id) }).where(eq(prepSheetLines.id, l.id));
}

/** For the kitchen home page, end of day and alerts: how far along the day's prep is. */
export async function prepSheetProgress(db: DbOrTx, ctx: LocationContext, date: string) {
  const [sheet] = await db.select().from(prepSheets).where(and(eq(prepSheets.locationId, ctx.locationId), eq(prepSheets.businessDate, date)));
  if (!sheet) return { created: false, counted: false, toMake: 0, made: 0 };
  const lines = await db.select({ toMake: prepSheetLines.toMake, made: prepSheetLines.made }).from(prepSheetLines).where(inArray(prepSheetLines.sheetId, [sheet.id]));
  const needed = lines.filter((l) => l.toMake !== null && D(l.toMake).gt(ZERO));
  return { created: true, counted: sheet.status === "counted", toMake: needed.length, made: needed.filter((l) => l.made).length };
}
