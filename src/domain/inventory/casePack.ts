import { D, Decimal, DecimalInput } from "../money";
import { IngredientUnits, normalizeUnit, parsePackSize } from "./units";

/**
 * What is inside one case, for counting. Built from the vendor pack notation on the
 * latest invoice line (e.g. "4/5 LB" = 4 bags of 5 lb). Lets a counter enter full cases
 * and unopened inner packs (bags, cans, bottles) instead of weighing everything.
 */
export interface CasePack {
  /** Base units in one full case. */
  caseBase: string;
  /** Inner packs per case, e.g. 4 in "4/5 LB". Null when the case has no inner packs. */
  innerCount: number | null;
  /** Singular name of an inner pack, e.g. "bag". */
  innerName: string | null;
  /** Base units in one inner pack. */
  innerBase: string | null;
  /** Size of one inner pack as printed, e.g. "5 lb". */
  innerSize: string | null;
}

/** Words vendors use on invoice lines, mapped to the singular name a counter would say. */
const INNER_WORDS: [RegExp, string][] = [
  [/\b(bags?|bg)\b/, "bag"],
  [/\b(bottles?|btls?|bt)\b/, "bottle"],
  [/\b(cans?)\b/, "can"],
  [/\b(jars?)\b/, "jar"],
  [/\b(jugs?)\b/, "jug"],
  [/\b(tubs?)\b/, "tub"],
  [/\b(boxe?s?|bx)\b/, "box"],
  [/\b(pouch(es)?)\b/, "pouch"],
  [/\b(loaf|loaves)\b/, "loaf"],
  [/\b(sleeves?|slv)\b/, "sleeve"],
  [/\b(rolls?)\b/, "roll"],
  [/\b(cartons?|ctns?)\b/, "carton"],
  [/\b(trays?)\b/, "tray"],
  [/\b(packs?|pks?|pkgs?|packages?)\b/, "pack"],
];

/** Best guess at what an inner pack is called, from the product description and purchase unit. Falls back to "pack". */
export function innerPackName(...texts: (string | null | undefined)[]): string {
  const s = texts.filter(Boolean).join(" ").toLowerCase();
  if (/#\s*10\b/.test(s)) return "can";
  for (const [re, name] of INNER_WORDS) if (re.test(s)) return name;
  return "pack";
}

export function plural(name: string, n: number | Decimal): string {
  if (D(n).eq(1)) return name;
  if (name === "box" || name === "pouch") return `${name}es`;
  if (name === "loaf") return "loaves";
  return `${name}s`;
}

/**
 * Case contents from the case size in base units and the vendor's pack text. The inner
 * pack size is the case size divided by the pack count, so it always adds up to the case
 * size the count line was started with.
 */
export function casePackFrom(
  caseBase: DecimalInput | null | undefined,
  packSize: string | null | undefined,
  ...nameHints: (string | null | undefined)[]
): CasePack | null {
  if (caseBase === null || caseBase === undefined || caseBase === "") return null;
  const total = D(caseBase);
  if (total.lte(0)) return null;
  const pack = parsePackSize(packSize);
  const out: CasePack = { caseBase: total.toString(), innerCount: null, innerName: null, innerBase: null, innerSize: null };
  if (!pack || !pack.packCount.isInteger() || pack.packCount.lte(1) || pack.packCount.gt(1000)) return out;
  const count = pack.packCount.toNumber();
  out.innerCount = count;
  out.innerName = innerPackName(...nameHints, packSize);
  out.innerBase = total.div(count).toString();
  out.innerSize = pack.unit.startsWith("#") ? pack.unit : `${trim(pack.size)} ${pack.unit}`;
  return out;
}

/** Units a count can use for a case: "case", and the inner pack name when there is one. Base units per unit. */
export function caseUnits(cp: CasePack | null): Record<string, string> {
  if (!cp) return {};
  const out: Record<string, string> = { case: cp.caseBase, cases: cp.caseBase };
  if (cp.innerName && cp.innerBase) {
    out[cp.innerName] = cp.innerBase;
    out[plural(cp.innerName, 2)] = cp.innerBase;
  }
  return out;
}

/** Adds case units to an ingredient's own custom units. The ingredient's own units win on a name clash. */
export function withCaseUnits<T extends IngredientUnits>(ing: T, cp: CasePack | null): T & { customUnits: Record<string, DecimalInput> } {
  const own = ing.customUnits ?? {};
  const ownNames = new Set(Object.keys(own).map(normalizeUnit));
  const extra = Object.entries(caseUnits(cp)).filter(([k]) => !ownNames.has(normalizeUnit(k)));
  return { ...ing, customUnits: { ...own, ...Object.fromEntries(extra) } };
}

/** "1 case = 4 bags × 5 lb", or null when the case has no inner packs. */
export function caseLabel(cp: CasePack | null): string | null {
  if (!cp || !cp.innerCount || !cp.innerName) return null;
  return `1 case = ${cp.innerCount} ${plural(cp.innerName, cp.innerCount)}${cp.innerSize ? ` × ${cp.innerSize}` : ""}`;
}

/**
 * Split a base quantity into whole cases, whole inner packs and what is left over, for
 * showing stock the way it sits on the shelf: "2 cases, 3 bags".
 */
export function splitIntoPacks(base: DecimalInput, cp: CasePack | null): { cases: number; inner: number; restBase: Decimal } | null {
  if (!cp) return null;
  let rest = D(base);
  if (rest.lte(0)) return null;
  const caseBase = D(cp.caseBase);
  // Tolerate rounding: 3.9999999 cases is 4 cases.
  const eps = D("0.000001");
  const cases = rest.plus(eps.times(caseBase)).div(caseBase).floor();
  rest = rest.minus(cases.times(caseBase));
  let inner = D(0);
  if (cp.innerBase) {
    const ib = D(cp.innerBase);
    inner = rest.plus(eps.times(ib)).div(ib).floor();
    rest = rest.minus(inner.times(ib));
  }
  if (rest.lt(0)) rest = D(0);
  return { cases: cases.toNumber(), inner: inner.toNumber(), restBase: rest };
}

/** "2 cases, 3 bags" for a base quantity, or null when it is less than one inner pack. */
export function packWords(base: DecimalInput, cp: CasePack | null): string | null {
  const s = splitIntoPacks(base, cp);
  if (!s || (s.cases === 0 && s.inner === 0)) return null;
  const parts: string[] = [];
  if (s.cases) parts.push(`${s.cases} ${plural("case", s.cases)}`);
  if (s.inner && cp!.innerName) parts.push(`${s.inner} ${plural(cp!.innerName, s.inner)}`);
  return parts.join(", ");
}

function trim(d: Decimal): string {
  return d.toDecimalPlaces(3).toString();
}
