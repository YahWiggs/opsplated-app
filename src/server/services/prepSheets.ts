import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db, DbOrTx } from "@/db/client";
import { ingredients, menuItems, prepSheetLines, prepSheets, recipes } from "@/db/schema";
import { buildPrepSheet, HISTORY_WEEKS, PREP_GROUPS, prepGroup, SheetNode, toMake } from "@/domain/inventory/prepEstimate";
import { versionOn } from "@/domain/inventory/recipes";
import { defaultDisplayUnit, normalizeUnit, toBase } from "@/domain/inventory/units";
import { D, ZERO } from "@/domain/money";
import { addDays } from "@/domain/sales/sales";
import { LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import { amount, DATE, getKitchenSettings, locationToday, parse, upsertKitchenSettings } from "./ops";
import { salesNodeUsage } from "./recipes";

/**
 * Prep sheets (like Decision Logic's daily prep sheet): pick a day and create the sheet.
 * It lists every food ingredient, prep recipe and item sold as is, each with the amount
 * needed to last until the cover time (2 pm) the next day, worked out from the product mix
 * of the same weekdays over the past six weeks and the recipes. Staff enter what's on hand
 * and Continue works out what to make. Items left blank are skipped.
 */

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
    nodes.push({ key: `i:${i.id}`, name: i.name, group: prepGroup(i.name), unit, perUnit: per.value, whole: i.baseUnit === "each" && unit === "each" });
  }
  // Prep recipes made ahead (dough, buns, chicken salad, tea). Ones that yield a portion are
  // sandwich builds and catering trays made to order, so they stay off the sheet.
  for (const r of recs) {
    const v = versionOn(book, r.id, date);
    if (!v) continue;
    const unit = normalizeUnit(v.yieldUnit);
    if (unit === "portion") continue;
    nodes.push({ key: `r:${r.id}`, name: r.name, group: prepGroup(r.name), unit, perUnit: D(1), whole: unit === "each" });
  }
  // Items sold as is (cookies, Cinnabons): menu items without a recipe that sold recently.
  for (const m of items) {
    if (m.recipeId || !soldKeys.has(`m:${m.id}`)) continue;
    nodes.push({ key: `m:${m.id}`, name: m.name, group: prepGroup(m.name), unit: "each", perUnit: D(1), whole: true });
  }
  return nodes;
}

export async function getPrepSheet(db: DbOrTx, ctx: LocationContext, date: string) {
  const [sheet] = await db.select().from(prepSheets).where(and(eq(prepSheets.locationId, ctx.locationId), eq(prepSheets.businessDate, date)));
  if (!sheet) return null;
  const lines = await db.select().from(prepSheetLines).where(eq(prepSheetLines.sheetId, sheet.id)).orderBy(asc(prepSheetLines.sortOrder));
  return { sheet, lines };
}

/** Section order: bread, desserts, meat, then everything else. */
function groupRank(g: string) {
  const i = (PREP_GROUPS as readonly string[]).indexOf(g);
  return i < 0 ? PREP_GROUPS.length : i;
}

/**
 * Create (or refresh) the prep sheet for a day. Refreshing recalculates every need from the
 * latest sales and settings and keeps the counts already entered.
 */
/** Every item that could go on a prep sheet for a date, with the sales usage behind it. */
async function candidates(db: DbOrTx, ctx: LocationContext, date: string) {
  const { usage, book } = await salesNodeUsage(db, ctx, addDays(date, -7 * HISTORY_WEEKS), addDays(date, -1));
  const sold = new Set<string>();
  for (const day of usage.values()) for (const k of day.keys()) if (k.startsWith("m:")) sold.add(k);
  const nodes = await sheetNodes(db, ctx, date, sold, book);
  nodes.sort((a, b) => groupRank(prepGroup(a.name)) - groupRank(prepGroup(b.name)) || a.name.localeCompare(b.name));
  return { nodes, usage };
}

/** For managers: every item that can be on the prep sheet, and whether it is on it. */
export async function prepSheetItems(db: DbOrTx, ctx: LocationContext) {
  requirePermission(ctx, "ops:manage");
  const { today } = await locationToday(db, ctx);
  const [{ nodes }, { prep }] = await Promise.all([candidates(db, ctx, today), getKitchenSettings(db, ctx)]);
  return nodes.map((n) => ({ key: n.key, name: n.name, group: n.group, unit: n.unit, shown: !prep.hidden.has(n.key) }));
}

/**
 * Choose which items show on the prep sheet. `listed` is every item the manager saw and
 * `shown` the ones left ticked; items not listed (added to recipes later) keep showing.
 */
export async function savePrepSheetItems(db: DbOrTx, ctx: LocationContext, listed: string[], shown: string[]) {
  requirePermission(ctx, "ops:manage");
  const KEY = /^[irm]:[0-9a-f-]{36}$/i;
  if (listed.length > 5000 || [...listed, ...shown].some((k) => !KEY.test(k))) throw new AppError("bad_request", "Invalid selection.");
  const { prep } = await getKitchenSettings(db, ctx);
  const on = new Set(shown);
  const hidden = new Set(prep.hidden);
  for (const k of listed) {
    if (on.has(k)) hidden.delete(k);
    else hidden.add(k);
  }
  await upsertKitchenSettings(db, ctx, { prepHidden: [...hidden] });
  return listed.filter((k) => on.has(k)).length;
}

export async function createPrepSheet(db: Db, ctx: LocationContext, date: string) {
  requirePermission(ctx, "kitchen:prep");
  parse(DATE, date);
  const { today } = await locationToday(db, ctx);
  if (date > addDays(today, 1)) throw new AppError("bad_request", "Prep sheets can be made for today or tomorrow at the latest.");
  const { prep } = await getKitchenSettings(db, ctx);
  const all = await candidates(db, ctx, date);
  const usage = all.usage;
  const nodes = all.nodes.filter((n) => !prep.hidden.has(n.key));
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
