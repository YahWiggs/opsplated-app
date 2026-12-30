import { dayOfWeek } from "../calendar";
import type { BakerOff, PrepDays } from "../closures";
import { D, Decimal, DecimalInput, ZERO } from "../money";
import { addDays } from "../sales/sales";
import { amountInYieldUnits, ItemSaleRow, MenuItemDef, ModifierDef, RecipeBook, versionOn } from "./recipes";
import { toBase } from "./units";

/**
 * Prep estimates: how much of each prep item to have ready so it lasts until a set time
 * (2 pm by default) the next day, from the product mix of the same weekdays in the past
 * six weeks and the recipes.
 *
 * Sales are exploded through the recipes into every node they touch: raw ingredients (in
 * base units), prep recipes such as chicken salad (in that recipe's yield unit) and the
 * menu items themselves (count sold). A prep item links to one of those nodes, plus how
 * much of it one prep unit holds (1 pan = 3 lb turkey), so usage turns into prep units.
 */

/** Node keys: "i:<ingredientId>", "r:<recipeId>", "m:<menuItemId>". */
export type NodeUsage = Map<string, Decimal>;

export const HISTORY_WEEKS = 6;

/** Usage of every ingredient and sub-recipe for ONE yield unit of a recipe, on a date. */
export function explodeNodes(book: RecipeBook, recipeId: string, date: string, cache = new Map<string, NodeUsage | null>(), path: string[] = []): NodeUsage | null {
  const key = `${recipeId}@${date}`;
  if (cache.has(key)) return cache.get(key)!;
  if (path.includes(recipeId)) return null;
  const v = versionOn(book, recipeId, date);
  const yieldQty = v ? D(v.yieldQuantity) : ZERO;
  if (!v || yieldQty.lte(0)) {
    cache.set(key, null);
    return null;
  }
  const out: NodeUsage = new Map();
  for (const line of v.lines) {
    const trim = D(line.trimYield ?? 1);
    if (trim.lte(0) || trim.gt(1)) continue;
    if (line.ingredientId) {
      const ing = book.ingredients.get(line.ingredientId);
      const base = ing ? toBase(line.quantity, line.unit, ing) : null;
      if (base?.ok) add(out, `i:${line.ingredientId}`, base.value.div(trim).div(yieldQty));
    } else if (line.subRecipeId) {
      const subV = versionOn(book, line.subRecipeId, date);
      if (!subV) continue;
      const amount = amountInYieldUnits(D(line.quantity), line.unit, subV.yieldUnit);
      if (typeof amount === "string") continue;
      const factor = amount.div(trim).div(yieldQty);
      add(out, `r:${line.subRecipeId}`, factor);
      const sub = explodeNodes(book, line.subRecipeId, date, cache, [...path, recipeId]);
      if (sub) for (const [k, q] of sub) add(out, k, q.times(factor));
    }
  }
  cache.set(key, out);
  return out;
}

/** Usage of every node per business date, from item-level sales. */
export function nodeUsageByDate(
  sales: ItemSaleRow[],
  book: RecipeBook,
  menuItems: Map<string, MenuItemDef>,
  modifiers: Map<string, ModifierDef> = new Map(),
): Map<string, NodeUsage> {
  const byDate = new Map<string, NodeUsage>();
  const cache = new Map<string, NodeUsage | null>();
  for (const s of sales) {
    const consumed = D(s.quantity).plus(s.preparedVoids ?? 0);
    let day = byDate.get(s.businessDate);
    if (!day) byDate.set(s.businessDate, (day = new Map()));
    if (s.modifierId) {
      const mod = modifiers.get(s.modifierId);
      for (const l of mod?.lines ?? []) {
        const ing = book.ingredients.get(l.ingredientId);
        const base = ing ? toBase(l.quantity, l.unit, ing) : null;
        if (base?.ok) add(day, `i:${l.ingredientId}`, base.value.times(consumed));
      }
      continue;
    }
    if (!s.menuItemId) continue;
    add(day, `m:${s.menuItemId}`, consumed);
    const recipeId = menuItems.get(s.menuItemId)?.recipeId;
    if (!recipeId) continue;
    add(day, `r:${recipeId}`, consumed);
    const ex = explodeNodes(book, recipeId, s.businessDate, cache);
    if (ex) for (const [k, q] of ex) add(day, k, q.times(consumed));
  }
  return byDate;
}

export interface PrepSource {
  ingredientId?: string | null;
  recipeId?: string | null;
  menuItemId?: string | null;
  perUnitQuantity?: DecimalInput | null;
  perUnitUnit?: string | null;
  /** The prep item's own unit, used when no per-unit amount is given and it converts (e.g. "lb"). */
  unit?: string | null;
}

export type SourceConversion = { ok: true; key: string; perUnit: Decimal; whole: boolean } | { ok: false; error: string } | null;

/**
 * The node a prep item draws from, and how much of that node one prep unit holds.
 * Null when the item is not linked. `whole` means the item comes in whole pieces, so the
 * estimate is rounded up to a whole number.
 */
export function sourceConversion(src: PrepSource, book: RecipeBook, date: string): SourceConversion {
  const qty = src.perUnitQuantity === null || src.perUnitQuantity === undefined || src.perUnitQuantity === "" ? D(1) : D(src.perUnitQuantity);
  if (qty.lte(0)) return { ok: false, error: "The amount in one prep unit must be more than zero." };
  const own = src.unit?.trim() || null;
  const explicit = src.perUnitUnit?.trim() || null;
  if (src.menuItemId) return { ok: true, key: `m:${src.menuItemId}`, perUnit: qty, whole: true };
  if (src.ingredientId) {
    const ing = book.ingredients.get(src.ingredientId);
    if (!ing) return { ok: false, error: "That ingredient no longer exists." };
    const unit = explicit ?? (own && toBase(1, own, ing).ok ? own : null);
    const base = toBase(qty, unit ?? ing.baseUnit, ing);
    if (!base.ok) return { ok: false, error: `${ing.name ?? "Ingredient"}: ${base.error}` };
    return { ok: true, key: `i:${src.ingredientId}`, perUnit: base.value, whole: ing.baseUnit === "each" && (!unit || unit === "each" || unit === "ea") };
  }
  if (src.recipeId) {
    const v = versionOn(book, src.recipeId, date);
    if (!v) return { ok: false, error: "That recipe has no version in effect." };
    const unit = explicit ?? (own && typeof amountInYieldUnits(D(1), own, v.yieldUnit) !== "string" ? own : null);
    const amount = amountInYieldUnits(qty, unit ?? v.yieldUnit, v.yieldUnit);
    if (typeof amount === "string") return { ok: false, error: amount };
    return { ok: true, key: `r:${src.recipeId}`, perUnit: amount, whole: false };
  }
  return null;
}

export type CountAt = "open" | "after_lunch" | "close";

export interface CoverSettings {
  /** When on-hand is counted on the prep day. */
  countAt: CountAt;
  /** Percent of a day's sales done by the cover-until time (e.g. by 2 pm). */
  coverShare: number;
  /** Extra percent on top of the estimate. */
  cushionPct: number;
}

/**
 * Share of the prep day and of the next day the prep has to cover.
 * Counted at open: all of today, plus tomorrow up to the cover time.
 * Counted after lunch (around the cover time): the rest of today, plus tomorrow up to the cover time.
 * Counted at close: tomorrow up to the cover time.
 */
export function coverShares(s: CoverSettings): { today: Decimal; tomorrow: Decimal } {
  const share = Decimal.min(Decimal.max(D(s.coverShare), 0), 100).div(100);
  const today = s.countAt === "open" ? D(1) : s.countAt === "after_lunch" ? D(1).minus(share) : ZERO;
  return { today, tomorrow: share };
}

const everyDayOpen = (prepDate: string): PrepDays => ({ open: true, next: addDays(prepDate, 1) });

/** Drop the share of any day the store is closed. `next` says whether the next day still counts. */
function onOpenDays(s: { today: Decimal; tomorrow: Decimal }, days: PrepDays) {
  const next = days.open && days.next !== null;
  return { today: days.open ? s.today : ZERO, tomorrow: next ? s.tomorrow : ZERO, next };
}

/** The past dates (newest first) with the same weekday as `target`, within the history window before `prepDate`. */
export function sameWeekdays(target: string, prepDate: string, weeks = HISTORY_WEEKS): string[] {
  const dow = dayOfWeek(target);
  const out: string[] = [];
  for (let d = addDays(prepDate, -1); d >= addDays(prepDate, -7 * weeks); d = addDays(d, -1)) if (dayOfWeek(d) === dow) out.push(d);
  return out;
}

export interface DayAverage {
  /** Average prep units used on that weekday, or null without history. */
  average: Decimal | null;
  /** How many of those weekdays had item sales. */
  days: number;
}

export interface PrepEstimate {
  /** Recommended amount to have ready, in prep units, after the cushion and rounding. Null without history. */
  need: Decimal | null;
  today: DayAverage;
  tomorrow: DayAverage;
  error: string | null;
}

function dayAverage(key: string, perUnit: Decimal, dates: string[], usage: Map<string, NodeUsage>): DayAverage {
  const withData = dates.filter((d) => usage.has(d));
  if (!withData.length) return { average: null, days: 0 };
  const total = withData.reduce((s, d) => s.plus(usage.get(d)!.get(key) ?? ZERO), ZERO);
  return { average: total.div(withData.length).div(perUnit), days: withData.length };
}

/**
 * The estimate for one prep item prepped on `prepDate`: average use on the last six of the
 * same weekday (for the prep day and for the next day), weighted by the share of each day
 * the prep covers, plus the cushion. Rounded up to 0.1, or to a whole number for pieces.
 */
export function estimatePrep(conv: SourceConversion, prepDate: string, usage: Map<string, NodeUsage>, settings: CoverSettings, days: PrepDays = everyDayOpen(prepDate)): PrepEstimate {
  const empty = { average: null, days: 0 };
  if (!conv) return { need: null, today: empty, tomorrow: empty, error: null };
  if (!conv.ok) return { need: null, today: empty, tomorrow: empty, error: conv.error };
  const shares = onOpenDays(coverShares(settings), days);
  const today = dayAverage(conv.key, conv.perUnit, sameWeekdays(prepDate, prepDate), usage);
  const tomorrow = days.next ? dayAverage(conv.key, conv.perUnit, sameWeekdays(days.next, prepDate), usage) : empty;
  const needToday = shares.today.gt(0);
  if ((needToday && today.average === null) || (shares.next && tomorrow.average === null)) return { need: null, today, tomorrow, error: null };
  const raw = (needToday ? today.average!.times(shares.today) : ZERO).plus((tomorrow.average ?? ZERO).times(shares.tomorrow)).times(D(100).plus(settings.cushionPct).div(100));
  const need = conv.whole ? raw.ceil() : raw.times(10).ceil().div(10);
  return { need, today, tomorrow, error: null };
}

const roundUp = (v: Decimal, whole: boolean) => (whole ? v.ceil() : v.times(10).ceil().div(10));

function add(m: NodeUsage, k: string, q: Decimal) {
  m.set(k, (m.get(k) ?? ZERO).plus(q));
}

// ---------------------------------------------------------------------------
// Prep sheet: every item in the restaurant at once
// ---------------------------------------------------------------------------

export interface SheetNode {
  /** "i:<id>", "r:<id>" or "m:<id>". */
  key: string;
  name: string;
  /** Section on the sheet, e.g. a storage area, "Prep recipes" or "Sold as is". */
  group: string;
  /** Unit the count is entered in. */
  unit: string;
  /** How much of the node's usage unit one count unit is (e.g. grams per lb). */
  perUnit: Decimal;
  /** Counted in whole pieces, so the need rounds up to a whole number. */
  whole: boolean;
  /** The store's own rule for this item, if it has one. */
  rule?: SheetRule;
  /** Extra for this day only, on top of the estimate (a catering), in the count unit. */
  extra?: Decimal | null;
}

export interface SheetRule {
  /**
   * Cover only the first day the prep is for, up to this share (0 to 1) of that day's
   * sales: e.g. Cinnabons until 1 PM then bake fresh, or au jus for the day (1).
   * Null follows the store setting, into the next day.
   */
  dayShare: Decimal | null;
  /** Never need more than this, in the count unit (e.g. 2 soup bags a well holds). */
  max: Decimal | null;
  /** Always need exactly this, whatever sales say (e.g. 1 bag of au jus a day). */
  fixed?: Decimal | null;
  /** Never need less than this on a weekday (Mon to Fri) or weekend (Sat, Sun) prep day. */
  min?: Decimal | null;
  minWeekend?: Decimal | null;
  /** Cushion percent in place of the store's. */
  cushionPct?: Decimal | null;
}

/**
 * Shares of today and tomorrow for an item that covers just one day, up to `dayShare` of it.
 * Counted at open it is today; after lunch, what's left of today past the store's lunch share;
 * at close, the next day.
 */
export function dayOnlyShares(s: CoverSettings, dayShare: Decimal): { today: Decimal; tomorrow: Decimal } {
  const share = Decimal.min(Decimal.max(dayShare, 0), 1);
  const lunch = Decimal.min(Decimal.max(D(s.coverShare), 0), 100).div(100);
  if (s.countAt === "open") return { today: share, tomorrow: ZERO };
  if (s.countAt === "after_lunch") return { today: Decimal.max(share.minus(lunch), ZERO), tomorrow: ZERO };
  return { today: ZERO, tomorrow: share };
}

export interface SheetLine {
  key: string;
  name: string;
  group: string;
  unit: string;
  need: Decimal;
  todayAvg: Decimal | null;
  tomorrowAvg: Decimal | null;
}

/**
 * The need for every node on a prep day, in its count unit: enough to last until the
 * cover time the next day, from the last six of the same weekdays, plus the cushion.
 * Nodes with no history get a need of zero (they stay on the sheet; a blank count skips them).
 * When the store is closed for all of what the prep covers, every need is zero, even with a
 * minimum or a fixed amount.
 *
 * With `bakerOff`, bread covers all of the day off too, and the day the baker is back until
 * the cover time. That replaces a "bake fresh today" rule, since nobody is there to bake.
 * Minimums and maximums are set for a normal sheet, so they grow with the time covered, and
 * a fixed daily amount doubles for the second day.
 */
export function buildPrepSheet(nodes: SheetNode[], prepDate: string, usage: Map<string, NodeUsage>, settings: CoverSettings, days: PrepDays = everyDayOpen(prepDate), bakerOff: BakerOff | null = null): { lines: SheetLine[]; todayDays: number; tomorrowDays: number } {
  const shares = coverShares(settings);
  const nothingToCover = !days.open || (settings.countAt === "close" && days.next === null);
  const todayDates = sameWeekdays(prepDate, prepDate).filter((d) => usage.has(d));
  const tomorrowDates = days.next ? sameWeekdays(days.next, prepDate).filter((d) => usage.has(d)) : [];
  const backDates = bakerOff?.back ? sameWeekdays(bakerOff.back, prepDate).filter((d) => usage.has(d)) : [];
  const avg = (key: string, dates: string[], perUnit: Decimal) =>
    dates.length ? dates.reduce((s, d) => s.plus(usage.get(d)!.get(key) ?? ZERO), ZERO).div(dates.length).div(perUnit) : null;
  const cushion = D(100).plus(settings.cushionPct).div(100);
  const dow = dayOfWeek(prepDate);
  const weekend = dow === 0 || dow === 6;
  const lines = nodes.map((n) => {
    const t = avg(n.key, todayDates, n.perUnit);
    const m = avg(n.key, tomorrowDates, n.perUnit);
    const sh = onOpenDays(n.rule?.dayShare ? dayOnlyShares(settings, n.rule.dayShare) : shares, days);
    const extended = !!bakerOff?.off && n.group === "Bread";
    const cover = extended ? { today: days.open ? shares.today : ZERO, tomorrow: D(1), back: bakerOff.back ? shares.tomorrow : ZERO } : { ...sh, back: ZERO };
    const normally = sh.today.plus(sh.tomorrow);
    const grow = (v: Decimal | null | undefined) => {
      if (!v || !extended) return v;
      const g = v.times(normally.gt(0) ? Decimal.max(cover.today.plus(cover.tomorrow).plus(cover.back).div(normally), 1) : 1);
      return roundUp(g, n.whole);
    };
    const c = n.rule?.cushionPct ? D(100).plus(n.rule.cushionPct).div(100) : cushion;
    const back = cover.back.gt(0) ? (avg(n.key, backDates, n.perUnit) ?? ZERO) : ZERO;
    const raw = (cover.today.gt(0) ? (t ?? ZERO).times(cover.today) : ZERO).plus((m ?? ZERO).times(cover.tomorrow)).plus(back.times(cover.back)).times(c);
    const rounded = roundUp(raw, n.whole);
    const min = grow(weekend ? (n.rule?.minWeekend ?? n.rule?.min) : n.rule?.min);
    const max = grow(n.rule?.max);
    const fixed = extended ? n.rule?.fixed?.times(2) : n.rule?.fixed;
    const floored = min ? Decimal.max(rounded, min) : rounded;
    const capped = max ? Decimal.min(floored, max) : floored;
    // An extra (a catering) goes on top of everything, even a maximum or fixed amount.
    const base = nothingToCover ? ZERO : (fixed ?? capped);
    const need = n.extra ? base.plus(n.extra) : base;
    return { key: n.key, name: n.name, group: n.group, unit: n.unit, need, todayAvg: t, tomorrowAvg: m };
  });
  return { lines, todayDays: todayDates.length, tomorrowDays: tomorrowDates.length };
}

/** What to make: need minus the count, never below zero. A blank count means the item is skipped. */
export function toMake(need: DecimalInput, onHand: DecimalInput | null, whole: boolean): Decimal | null {
  if (onHand === null) return null;
  const diff = Decimal.max(D(need).minus(onHand), ZERO);
  return whole ? diff.ceil() : diff.times(10).ceil().div(10);
}

/** Prep sheet sections in order: the morning prep focus first, everything else after. */
export const PREP_GROUPS = ["Bread", "Desserts", "Meat", "Other items"] as const;

const DESSERT = /\b(cookies?|brownies?|cinnabons?|minibons?|frosting|icing|cakes?|desserts?|pies?|muffins?|cinnamon|cheesecake)\b/i;
const BREAD = /\b(buns?|breads?|breadsticks?|dough|loaf|loaves|crusts?|flatbreads?|rolls?|tortillas?|hoagies?|bagels?|croissants?|sourdough|rye|yeast)\b/i;
const MEAT = /\b(turkey|ham|beef|pastrami|corned|chicken|bacon|salami|pepperoni|sausages?|pre-?stack|brisket|pork|tuna|meats?|steak|philly|capicola|prosciutto)\b/i;

/** Which prep sheet section an item belongs in, from its name. Soups stay with other items. */
export function prepGroup(name: string): (typeof PREP_GROUPS)[number] {
  if (/\bsoups?\b/i.test(name)) return "Other items";
  if (DESSERT.test(name)) return "Desserts";
  if (BREAD.test(name)) return "Bread";
  if (MEAT.test(name)) return "Meat";
  return "Other items";
}

/**
 * Assumed share of a day's sales done by each hour, for a lunch-heavy store open about
 * 10 AM to 9 PM. Stores don't upload sales by hour, so this only pre-fills an item rule's
 * "share of the day by then", which a manager can change. 2 PM matches the store default of 60%.
 */
export const ASSUMED_SALES_BY_HOUR: readonly (readonly [number, number])[] = [
  [10, 0], [11, 8], [12, 25], [13, 45], [14, 60], [15, 67], [16, 72], [17, 78], [18, 86], [19, 93], [20, 97], [21, 100],
];

/** Assumed percent of the day's sales done by a time ("13:00"), from ASSUMED_SALES_BY_HOUR. */
export function assumedShareBy(time: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!m) return 100;
  const t = Number(m[1]) + Number(m[2]) / 60;
  const pts = ASSUMED_SALES_BY_HOUR;
  if (t <= pts[0][0]) return 0;
  for (let i = 1; i < pts.length; i++) {
    const [h1, s1] = pts[i];
    const [h0, s0] = pts[i - 1];
    if (t <= h1) return Math.round(s0 + ((s1 - s0) * (t - h0)) / (h1 - h0));
  }
  return 100;
}
