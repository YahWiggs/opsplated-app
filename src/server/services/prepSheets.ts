import { and, asc, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import type { Db, DbOrTx } from "@/db/client";
import { ingredients, menuItems, prepExtras, prepItemRules, prepSheetLines, prepSheets, recipes } from "@/db/schema";
import { assumedShareBy, buildPrepSheet, HISTORY_WEEKS, PREP_GROUPS, prepGroup, SheetLine, SheetNode, toMake } from "@/domain/inventory/prepEstimate";
import { amountInYieldUnits, versionOn } from "@/domain/inventory/recipes";
import { defaultDisplayUnit, normalizeUnit, toBase } from "@/domain/inventory/units";
import { D, ZERO } from "@/domain/money";
import { addDays } from "@/domain/sales/sales";
import { LocationContext, requirePermission } from "../access";
import { AppError } from "../errors";
import { bakerOffFor, prepDaysFor } from "./closures";
import { amount, DATE, getKitchenSettings, locationToday, parse, upsertKitchenSettings } from "./ops";
import { salesNodeUsage } from "./recipes";

/**
 * Prep sheets (like Decision Logic's daily prep sheet): pick a day and create the sheet.
 * It starts with the everyday items a manager chose (from every food ingredient, prep recipe
 * and item sold as is), and staff can add more for that day. Each item shows the amount needed to last until the cover time (2 pm) the next day, worked out from the product mix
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
  const lines = await db.select().from(prepSheetLines).where(eq(prepSheetLines.sheetId, sheet.id));
  lines.sort((a, b) => bySection({ group: a.groupName, name: a.name }, { group: b.groupName, name: b.name }));
  return { sheet, lines };
}

/** Section order: bread, desserts, meat, then everything else. */
function groupRank(g: string) {
  const i = (PREP_GROUPS as readonly string[]).indexOf(g);
  return i < 0 ? PREP_GROUPS.length : i;
}

/** Section order, then by name, so items added during the day sit with their section. */
function bySection(a: { group: string; name: string }, b: { group: string; name: string }) {
  return groupRank(a.group) - groupRank(b.group) || a.group.localeCompare(b.group) || a.name.localeCompare(b.name);
}

/**
 * Every item that could go on a prep sheet for a date, with the sales usage behind it.
 * Items sold as is only count while they are selling, unless they are in `keep`.
 */
async function candidates(db: DbOrTx, ctx: LocationContext, date: string, keep: Iterable<string>) {
  const { usage, book } = await salesNodeUsage(db, ctx, addDays(date, -7 * HISTORY_WEEKS), addDays(date, -1));
  const sold = new Set<string>(keep);
  for (const day of usage.values()) for (const k of day.keys()) if (k.startsWith("m:")) sold.add(k);
  const [raw, rules] = await Promise.all([sheetNodes(db, ctx, date, sold, book), loadRules(db, ctx)]);
  const nodes = raw.map((n) => withRule(n, rules.get(n.key), book));
  nodes.sort(bySection);
  return { nodes, usage, rules };
}

// ---------------------------------------------------------------------------
// Item rules: cover part of a day, count in packs, cap, shelf life
// ---------------------------------------------------------------------------

type RuleRow = typeof prepItemRules.$inferSelect;

async function loadRules(db: DbOrTx, ctx: LocationContext) {
  const rows = await db.select().from(prepItemRules).where(eq(prepItemRules.locationId, ctx.locationId));
  return new Map(rows.map((r) => [r.nodeKey, r]));
}

/** How much of a node's usage unit one pack is, or null when the pack can't be converted. */
function packPerUnit(n: SheetNode, rule: RuleRow, book: Awaited<ReturnType<typeof salesNodeUsage>>["book"]) {
  if (!rule.packQuantity || !rule.packUnit) return null;
  const qty = D(rule.packQuantity);
  const unit = normalizeUnit(rule.packUnit);
  if (n.key.startsWith("i:")) {
    const ing = book.ingredients.get(n.key.slice(2));
    if (!ing) return null;
    const r = toBase(qty, unit, ing);
    return r.ok && r.value.gt(0) ? r.value : null;
  }
  if (n.key.startsWith("r:")) {
    const r = amountInYieldUnits(qty, unit, n.unit);
    return typeof r === "string" || r.lte(0) ? null : r.times(n.perUnit);
  }
  return unit === "each" ? qty.times(n.perUnit) : null;
}

/** A sheet node with the store's rule for it: counted in packs, covering part of a day, capped. */
function withRule(n: SheetNode, rule: RuleRow | undefined, book: Awaited<ReturnType<typeof salesNodeUsage>>["book"]): SheetNode {
  if (!rule) return n;
  const pack = packPerUnit(n, rule, book);
  const fixed = rule.fixedNeed ? D(rule.fixedNeed) : null;
  // A fixed amount can name what it's counted in (bag) without a size to convert.
  const out: SheetNode = pack
    ? { ...n, unit: rule.packLabel?.trim() || "pack", perUnit: pack, whole: true }
    : fixed && rule.packLabel
      ? { ...n, unit: rule.packLabel.trim(), whole: fixed.isInteger() }
      : { ...n };
  const dayShare = rule.coverUntil ? D(rule.coverShare ?? 100).div(100) : null;
  const max = rule.maxNeed ? D(rule.maxNeed) : null;
  const min = rule.minNeed ? D(rule.minNeed) : null;
  const minWeekend = rule.minNeedWeekend ? D(rule.minNeedWeekend) : null;
  const cushionPct = rule.cushionPct ? D(rule.cushionPct) : null;
  if (dayShare || max || fixed || min || minWeekend || cushionPct) out.rule = { dayShare, max, fixed, min, minWeekend, cushionPct };
  return out;
}

export interface PrepRuleView {
  key: string;
  name: string;
  group: string;
  /** The unit the item is counted in before any pack. */
  unit: string;
  coverUntil: string | null;
  coverShare: string | null;
  packQuantity: string | null;
  packUnit: string | null;
  packLabel: string | null;
  maxNeed: string | null;
  minNeed: string | null;
  minNeedWeekend: string | null;
  cushionPct: string | null;
  fixedNeed: string | null;
  shelfLifeHours: number | null;
  /** A pack is set but can't be converted to the item's unit. */
  packProblem: boolean;
}

/** For managers: every item that can be on the prep sheet, with its rule if it has one. */
export async function prepItemRuleList(db: DbOrTx, ctx: LocationContext): Promise<PrepRuleView[]> {
  requirePermission(ctx, "ops:manage");
  const { today } = await locationToday(db, ctx);
  const { prep } = await getKitchenSettings(db, ctx);
  const { usage, book } = await salesNodeUsage(db, ctx, addDays(today, -7 * HISTORY_WEEKS), addDays(today, -1));
  const sold = new Set<string>(prep.everyday ?? []);
  for (const day of usage.values()) for (const k of day.keys()) if (k.startsWith("m:")) sold.add(k);
  const rules = await loadRules(db, ctx);
  for (const k of rules.keys()) sold.add(k);
  const nodes = (await sheetNodes(db, ctx, today, sold, book)).sort(bySection);
  return nodes.map((n) => {
    const r = rules.get(n.key);
    return {
      key: n.key,
      name: n.name,
      group: n.group,
      unit: n.unit,
      coverUntil: r?.coverUntil ?? null,
      coverShare: r?.coverShare ? D(r.coverShare).toString() : null,
      packQuantity: r?.packQuantity ? D(r.packQuantity).toString() : null,
      packUnit: r?.packUnit ?? null,
      packLabel: r?.packLabel ?? null,
      maxNeed: r?.maxNeed ? D(r.maxNeed).toString() : null,
      minNeed: r?.minNeed ? D(r.minNeed).toString() : null,
      minNeedWeekend: r?.minNeedWeekend ? D(r.minNeedWeekend).toString() : null,
      cushionPct: r?.cushionPct ? D(r.cushionPct).toString() : null,
      fixedNeed: r?.fixedNeed ? D(r.fixedNeed).toString() : null,
      shelfLifeHours: r?.shelfLifeHours ?? null,
      packProblem: !!r?.packQuantity && !packPerUnit(n, r, book),
    };
  });
}

export interface PrepRuleInput {
  /** "" follows the store setting, "day" is all of the prep day, "HH:MM" is the prep day until then. */
  cover: string;
  coverShare: string;
  packQuantity: string;
  packUnit: string;
  packLabel: string;
  maxNeed: string;
  /** Optional, so older forms still save. */
  minNeed?: string;
  minNeedWeekend?: string;
  cushionPct?: string;
  fixedNeed: string;
  shelfLifeHours: string;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Short notes for the sheet on items with their own rule, like "Until 1 PM · 24 hr shelf life". */
export async function prepRuleNotes(db: DbOrTx, ctx: LocationContext) {
  const rules = await loadRules(db, ctx);
  const clock = (t: string) => {
    const [h, m] = t.split(":").map(Number);
    return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
  };
  const out = new Map<string, string>();
  for (const [k, r] of rules) {
    const parts = [
      r.fixedNeed ? "Same amount every day" : r.coverUntil === "day" ? "Today only" : r.coverUntil ? `Until ${clock(r.coverUntil)}, then make fresh` : null,
      r.minNeed || r.minNeedWeekend ? `at least ${[r.minNeed && `${D(r.minNeed).toString()} weekdays`, r.minNeedWeekend && `${D(r.minNeedWeekend).toString()} weekends`].filter(Boolean).join(", ")}` : null,
      r.cushionPct ? `${D(r.cushionPct).toString()}% cushion` : null,
      r.maxNeed ? `max ${D(r.maxNeed).toString()}` : null,
      r.shelfLifeHours ? `${r.shelfLifeHours} hr shelf life` : null,
    ].filter(Boolean);
    if (parts.length) out.set(k, parts.join(" · "));
  }
  return out;
}

/**
 * Save one item's rule (an all-blank rule removes it). Sheets for today and tomorrow are
 * refreshed so the new needs show right away.
 */
export async function savePrepItemRule(db: Db, ctx: LocationContext, nodeKey: string, input: PrepRuleInput) {
  requirePermission(ctx, "ops:manage");
  if (!NODE_KEY.test(nodeKey)) throw new AppError("bad_request", "Invalid item.");
  const cover = input.cover.trim();
  if (cover && cover !== "day" && !TIME.test(cover)) throw new AppError("bad_request", "Pick a time for how long the item has to last.");
  let coverShare: string | null = null;
  if (cover) {
    coverShare = cover === "day" ? "100" : amount(input.coverShare || String(assumedShareBy(cover)), "the share of the day's sales", { min: 0 });
    if (D(coverShare!).gt(100)) throw new AppError("bad_request", "The share of the day's sales can't be over 100%.");
  }
  const packQuantity = amount(input.packQuantity, "the pack size", { min: 0 });
  if (packQuantity && D(packQuantity).lte(0)) throw new AppError("bad_request", "The pack size must be more than 0.");
  const packUnit = input.packUnit.trim().slice(0, 20) || null;
  if (packQuantity && !packUnit) throw new AppError("bad_request", "Enter the pack size's unit, like gal or lb.");
  const packLabel = input.packLabel.trim().slice(0, 20) || null;
  const maxNeed = amount(input.maxNeed, "the most to have", { min: 0 });
  const fixedNeed = amount(input.fixedNeed, "the fixed amount", { min: 0 });
  const minNeed = fixedNeed ? null : amount(input.minNeed ?? "", "the weekday minimum", { min: 0 });
  const minNeedWeekend = fixedNeed ? null : amount(input.minNeedWeekend ?? "", "the weekend minimum", { min: 0 });
  for (const m of [minNeed, minNeedWeekend]) if (m && maxNeed && D(m).gt(maxNeed)) throw new AppError("bad_request", "A minimum can't be more than the most to have.");
  const cushionPct = fixedNeed ? null : amount(input.cushionPct ?? "", "the cushion", { min: 0 });
  if (cushionPct && D(cushionPct).gt(200)) throw new AppError("bad_request", "The cushion can't be over 200%.");
  const shelf = amount(input.shelfLifeHours, "the shelf life", { min: 0 });
  if (shelf && (!D(shelf).isInteger() || D(shelf).gt(720))) throw new AppError("bad_request", "Shelf life is whole hours, up to 720.");
  const values = {
    coverUntil: cover || null,
    coverShare,
    packQuantity: packQuantity ? packQuantity : null,
    packUnit: packQuantity ? packUnit : null,
    packLabel: packQuantity || fixedNeed ? packLabel : null,
    maxNeed,
    minNeed,
    minNeedWeekend,
    cushionPct,
    fixedNeed,
    shelfLifeHours: shelf ? Number(shelf) : null,
  };
  const blank = Object.values(values).every((v) => v === null);
  if (blank) {
    await db.delete(prepItemRules).where(and(eq(prepItemRules.locationId, ctx.locationId), eq(prepItemRules.nodeKey, nodeKey)));
  } else {
    await db
      .insert(prepItemRules)
      .values({ organizationId: ctx.organizationId, locationId: ctx.locationId, nodeKey, ...values, updatedBy: ctx.userId })
      .onConflictDoUpdate({ target: [prepItemRules.locationId, prepItemRules.nodeKey], set: { ...values, updatedBy: ctx.userId, updatedAt: new Date() } });
  }
  await refreshOpenPrepSheets(db, ctx);
  return !blank;
}

type PrepSettings = Awaited<ReturnType<typeof getKitchenSettings>>["prep"];

/** Recalculate the sheets for today and tomorrow after a setting they depend on changes. Counts are kept. */
export async function refreshOpenPrepSheets(db: Db, ctx: LocationContext) {
  const { today } = await locationToday(db, ctx);
  const open = await db.select({ date: prepSheets.businessDate }).from(prepSheets).where(and(eq(prepSheets.locationId, ctx.locationId), gte(prepSheets.businessDate, today)));
  for (const s of open) await buildSheet(db, ctx, s.date);
}

/** Whether an item is on every new sheet. Until a manager saves the everyday items, that is all of them except hidden ones. */
const isEveryday = (prep: PrepSettings, key: string) => (prep.everyday ? prep.everyday.has(key) : !prep.hidden.has(key));

const NODE_KEY = /^[irm]:[0-9a-f-]{36}$/i;

/** How far back to look for items that were counted, to suggest as everyday items. */
const COUNTED_DAYS = 14;

/** For managers: every item that can be on the prep sheet, whether it is an everyday item, and whether it was counted lately. */
export async function prepSheetItems(db: DbOrTx, ctx: LocationContext) {
  requirePermission(ctx, "ops:manage");
  const { today } = await locationToday(db, ctx);
  const { prep } = await getKitchenSettings(db, ctx);
  const [{ nodes }, countedRows] = await Promise.all([
    candidates(db, ctx, today, prep.everyday ?? []),
    db
      .selectDistinct({ key: prepSheetLines.nodeKey })
      .from(prepSheetLines)
      .innerJoin(prepSheets, eq(prepSheets.id, prepSheetLines.sheetId))
      .where(and(eq(prepSheets.locationId, ctx.locationId), gte(prepSheets.businessDate, addDays(today, -COUNTED_DAYS)), isNotNull(prepSheetLines.onHand))),
  ]);
  const counted = new Set(countedRows.map((r) => r.key));
  return {
    saved: prep.everyday !== null,
    items: nodes.map((n) => ({ key: n.key, name: n.name, group: n.group, unit: n.unit, shown: isEveryday(prep, n.key), counted: counted.has(n.key) })),
  };
}

/**
 * Save the everyday items every new prep sheet starts with. `listed` is every item the
 * manager saw and `shown` the ones left ticked; everyday items that weren't listed stay.
 * Sheets already made for today or tomorrow are updated to match.
 */
export async function savePrepSheetItems(db: Db, ctx: LocationContext, listed: string[], shown: string[]) {
  requirePermission(ctx, "ops:manage");
  if (listed.length > 5000 || [...listed, ...shown].some((k) => !NODE_KEY.test(k))) throw new AppError("bad_request", "Invalid selection.");
  const { prep } = await getKitchenSettings(db, ctx);
  const on = new Set(shown);
  const everyday = new Set(prep.everyday ?? []);
  for (const k of listed) {
    if (on.has(k)) everyday.add(k);
    else everyday.delete(k);
  }
  if (!everyday.size) throw new AppError("bad_request", "Tick at least one item for the everyday prep sheet.");
  await upsertKitchenSettings(db, ctx, { prepDefault: [...everyday] });
  await refreshOpenPrepSheets(db, ctx);
  return listed.filter((k) => on.has(k)).length;
}

/**
 * Create (or refresh) the prep sheet for a day from the everyday items. Refreshing
 * recalculates every need from the latest sales and settings, and keeps the counts already
 * entered and the items added for that day.
 */
export async function createPrepSheet(db: Db, ctx: LocationContext, date: string, bakerOff?: boolean) {
  requirePermission(ctx, "kitchen:prep");
  parse(DATE, date);
  const { today } = await locationToday(db, ctx);
  if (date > addDays(today, 1)) throw new AppError("bad_request", "Prep sheets can be made for today or tomorrow at the latest.");
  return buildSheet(db, ctx, date, bakerOff);
}

/** Turn "the baker is off the next day" on or off for a day's sheet, so bread covers the day off too. */
export async function setPrepBakerOff(db: Db, ctx: LocationContext, date: string, on: boolean) {
  await openSheet(db, ctx, date);
  await buildSheet(db, ctx, date, on);
}

/** `bakerOff` left out keeps the choice already on the sheet. */
async function buildSheet(db: Db, ctx: LocationContext, date: string, bakerOff?: boolean) {
  const { prep } = await getKitchenSettings(db, ctx);
  const before = await getPrepSheet(db, ctx, date);
  const days = await prepDaysFor(db, ctx, date);
  const offDays = await bakerOffFor(db, ctx, date);
  const extras = extraTotals(await extrasOn(db, ctx, date));
  const { nodes: found, usage } = await candidates(db, ctx, date, [...(prep.everyday ?? []), ...(before?.lines ?? []).map((l) => l.nodeKey), ...extras.keys()]);
  const all = found.map((n) => (extras.has(n.key) ? { ...n, extra: extras.get(n.key)! } : n));

  return db.transaction(async (tx) => {
    const existing = await getPrepSheet(tx, ctx, date);
    const old = new Map((existing?.lines ?? []).map((l) => [l.nodeKey, l]));
    // Keep what was added for the day, and anything already counted.
    const nodes = all.filter((n) => isEveryday(prep, n.key) || n.extra || old.get(n.key)?.added || (old.get(n.key)?.onHand ?? null) !== null);
    const wasOff = !!existing?.sheet.settings.bakerOff;
    const off = (bakerOff ?? wasOff) ? offDays : null;
    const built = buildPrepSheet(nodes, date, usage, prep, days, off);
    const wholeOf = new Map(nodes.map((n) => [n.key, n.whole]));
    const settings = { countAt: prep.countAt, coverUntil: prep.coverUntil, coverShare: prep.coverShare, cushionPct: prep.cushionPct, days, ...(off ? { bakerOff: off } : {}) };
    let sheetId: string;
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
    if (built.lines.length) {
      await tx.insert(prepSheetLines).values(
        built.lines.map((l, i) => {
          const was = old.get(l.key);
          const whole = wholeOf.get(l.key) ?? false;
          // A count in another unit (lb before it was counted in bags) no longer fits.
          const onHand = was && was.unit === l.unit ? was.onHand : null;
          const values = lineValues(ctx, sheetId, l, whole, onHand);
          // Bread ticked off before the baker's day off was turned on still has more to make.
          const moreNow = !!off && !wasOff && D(values.toMake ?? 0).gt(was?.toMake ?? 0);
          return {
            ...values,
            // Same id, so a count being typed on another phone still saves.
            ...(was ? { id: was.id } : {}),
            made: onHand !== null && !moreNow && (was?.made ?? false),
            added: !isEveryday(prep, l.key),
            sortOrder: i,
          };
        }),
      );
    }
    return sheetId;
  });
}

function lineValues(ctx: LocationContext, sheetId: string, l: SheetLine, whole: boolean, onHand: string | null) {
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
  };
}

/** The sheet for a day that can still be changed (today or tomorrow). */
async function openSheet(db: DbOrTx, ctx: LocationContext, date: string) {
  requirePermission(ctx, "kitchen:prep");
  parse(DATE, date);
  const found = await getPrepSheet(db, ctx, date);
  if (!found) throw new AppError("not_found", "Create the prep sheet first.");
  const { today } = await locationToday(db, ctx);
  if (date < today) throw new AppError("bad_request", "Items can't be changed on a past prep sheet.");
  return found;
}

/** Items that aren't on a day's sheet yet and can be added to it. */
export async function prepSheetExtras(db: DbOrTx, ctx: LocationContext, date: string) {
  const found = await openSheet(db, ctx, date);
  const on = new Set(found.lines.map((l) => l.nodeKey));
  const { prep } = await getKitchenSettings(db, ctx);
  const { nodes } = await candidates(db, ctx, date, prep.everyday ?? []);
  return nodes.filter((n) => !on.has(n.key)).map((n) => ({ key: n.key, name: n.name, group: n.group, unit: n.unit }));
}

/** Add items to one day's sheet. The everyday items and the counts already entered don't change. */
export async function addPrepSheetItems(db: DbOrTx, ctx: LocationContext, date: string, keys: string[]) {
  const found = await openSheet(db, ctx, date);
  const wanted = new Set(keys);
  if (!wanted.size) throw new AppError("bad_request", "Pick at least one item to add.");
  if (wanted.size > 5000 || keys.some((k) => !NODE_KEY.test(k))) throw new AppError("bad_request", "Invalid selection.");
  const { prep } = await getKitchenSettings(db, ctx);
  const all = await candidates(db, ctx, date, prep.everyday ?? []);
  const nodes = all.nodes.filter((n) => wanted.has(n.key));
  if (nodes.length !== wanted.size) throw new AppError("not_found", "That item can't go on the prep sheet.");
  // Use the sheet's own estimate settings, so the new needs match the ones around them.
  const { lines } = buildPrepSheet(nodes, date, all.usage, found.sheet.settings as PrepSettings, found.sheet.settings.days, found.sheet.settings.bakerOff);
  const wholeOf = new Map(nodes.map((n) => [n.key, n.whole]));
  const rows = await db
    .insert(prepSheetLines)
    .values(lines.map((l) => ({ ...lineValues(ctx, found.sheet.id, l, wholeOf.get(l.key) ?? false, null), added: !isEveryday(prep, l.key) })))
    .onConflictDoNothing({ target: [prepSheetLines.sheetId, prepSheetLines.nodeKey] })
    .returning({ id: prepSheetLines.id });
  return rows.length;
}

/** Take an item that was added for the day back off. Everyday items stay on. */
export async function removePrepSheetItem(db: DbOrTx, ctx: LocationContext, date: string, lineId: string) {
  const found = await openSheet(db, ctx, date);
  const line = found.lines.find((l) => l.id === lineId);
  if (!line) throw new AppError("not_found", "That item is not on this prep sheet.");
  if (!line.added) throw new AppError("bad_request", "That's an everyday item. A manager can change those under Everyday items.");
  await db.delete(prepSheetLines).where(eq(prepSheetLines.id, line.id));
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
    if (!line) {
      // Taken off the sheet while this count was being typed.
      if (!c.onHand.trim()) continue;
      throw new AppError("not_found", "That item is not on this prep sheet.");
    }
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

// ---------------------------------------------------------------------------
// Extras: a set amount on top of one day's estimate (caterings)
// ---------------------------------------------------------------------------

/** How far ahead extras can be entered. */
const EXTRA_DAYS_AHEAD = 90;

async function extrasOn(db: DbOrTx, ctx: LocationContext, date: string) {
  return db.select().from(prepExtras).where(and(eq(prepExtras.locationId, ctx.locationId), eq(prepExtras.businessDate, date)));
}

function extraTotals(rows: { nodeKey: string; quantity: string }[]) {
  const out = new Map<string, ReturnType<typeof D>>();
  for (const r of rows) out.set(r.nodeKey, (out.get(r.nodeKey) ?? ZERO).plus(r.quantity));
  return out;
}

/** Notes for the sheet on items with an extra that day, like "+50 Catering: Smith office". */
export async function prepExtraNotes(db: DbOrTx, ctx: LocationContext, date: string) {
  const out = new Map<string, string>();
  for (const r of await extrasOn(db, ctx, date)) {
    const t = `+${D(r.quantity).toString()}${r.note ? ` ${r.note}` : " extra"}`;
    out.set(r.nodeKey, out.has(r.nodeKey) ? `${out.get(r.nodeKey)}, ${t}` : t);
  }
  return out;
}

/** Upcoming extras, and every item an extra can be for (in the unit the sheet counts it in). */
export async function prepExtrasPage(db: DbOrTx, ctx: LocationContext) {
  requirePermission(ctx, "kitchen:prep");
  const { today } = await locationToday(db, ctx);
  const { prep } = await getKitchenSettings(db, ctx);
  const [{ nodes }, rows] = await Promise.all([
    candidates(db, ctx, today, prep.everyday ?? []),
    db.select().from(prepExtras).where(and(eq(prepExtras.locationId, ctx.locationId), gte(prepExtras.businessDate, today))).orderBy(asc(prepExtras.businessDate), asc(prepExtras.createdAt)),
  ]);
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  return {
    today,
    items: nodes.map((n) => ({ key: n.key, name: n.name, group: n.group, unit: n.unit })),
    extras: rows.map((r) => ({ id: r.id, date: r.businessDate, key: r.nodeKey, name: byKey.get(r.nodeKey)?.name ?? "Item no longer on the prep sheet", unit: byKey.get(r.nodeKey)?.unit ?? "", quantity: D(r.quantity).toString(), note: r.note })),
  };
}

/** Add an extra amount of an item to a day's prep sheet (today or later). That day's sheet, if made, is refreshed. */
export async function addPrepExtra(db: Db, ctx: LocationContext, input: { date: string; nodeKey: string; quantity: string; note: string }) {
  requirePermission(ctx, "kitchen:prep");
  parse(DATE, input.date);
  if (!NODE_KEY.test(input.nodeKey)) throw new AppError("bad_request", "Pick an item.");
  const { today } = await locationToday(db, ctx);
  if (input.date < today) throw new AppError("bad_request", "Pick today or a later day.");
  if (input.date > addDays(today, EXTRA_DAYS_AHEAD)) throw new AppError("bad_request", `Extras can be added up to ${EXTRA_DAYS_AHEAD} days ahead.`);
  const quantity = amount(input.quantity, "the extra amount", { required: true, min: 0 })!;
  if (D(quantity).lte(0)) throw new AppError("bad_request", "The extra amount must be more than 0.");
  const { prep } = await getKitchenSettings(db, ctx);
  const { nodes } = await candidates(db, ctx, today, [...(prep.everyday ?? []), input.nodeKey]);
  if (!nodes.some((n) => n.key === input.nodeKey)) throw new AppError("not_found", "That item can't go on the prep sheet.");
  await db.insert(prepExtras).values({ organizationId: ctx.organizationId, locationId: ctx.locationId, businessDate: input.date, nodeKey: input.nodeKey, quantity, note: input.note.trim().slice(0, 80) || null, createdBy: ctx.userId });
  await refreshSheetOn(db, ctx, input.date);
}

export async function deletePrepExtra(db: Db, ctx: LocationContext, id: string) {
  requirePermission(ctx, "kitchen:prep");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("bad_request", "Invalid extra.");
  const [row] = await db.delete(prepExtras).where(and(eq(prepExtras.id, id), eq(prepExtras.locationId, ctx.locationId))).returning();
  if (!row) throw new AppError("not_found", "That extra is already gone.");
  await refreshSheetOn(db, ctx, row.businessDate);
}

async function refreshSheetOn(db: Db, ctx: LocationContext, date: string) {
  const { today } = await locationToday(db, ctx);
  if (date < today) return;
  const [sheet] = await db.select({ id: prepSheets.id }).from(prepSheets).where(and(eq(prepSheets.locationId, ctx.locationId), eq(prepSheets.businessDate, date), lte(prepSheets.businessDate, addDays(today, 1))));
  if (sheet) await buildSheet(db, ctx, date);
}
