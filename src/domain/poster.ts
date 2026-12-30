/** The fun bits of the printed schedule: a food for every crew member, and colors and a sign-off line that change each week. */

const FOODS = ["🍕", "🌮", "🍔", "🥨", "🍩", "🥑", "🌶️", "🍋", "🧀", "🥐", "🍓", "🍪", "🍄", "🥕", "🌽", "🍉", "🥞", "🧁", "🍍", "🥦", "🍜", "🍣", "🥝", "🧇", "🍒", "🥯", "🍿", "🍦", "🍟", "🥟"];

export interface PosterTheme { name: string; main: string; dark: string; tint: string; /** Text on the main color. */ on: string }

/** Neighbors in the list look clearly different, so a new week's poster stands out from the old one. */
const THEMES: PosterTheme[] = [
  { name: "tomato", main: "#e2533b", dark: "#8f2413", tint: "#fdeee9", on: "#fff" },
  { name: "blueberry", main: "#3f74c9", dark: "#1d3f7d", tint: "#eaf1fc", on: "#fff" },
  { name: "mango", main: "#f0a322", dark: "#7f4a00", tint: "#fef4dd", on: "#4a2b00" },
  { name: "basil", main: "#3c9a63", dark: "#17573a", tint: "#e8f6ed", on: "#fff" },
  { name: "beet", main: "#b5457f", dark: "#6d1f49", tint: "#fbebf3", on: "#fff" },
];

const SIGN_OFFS = [
  "Behind! Corner! Hot! Thank you, crew.",
  "Drink some water. Yes, you.",
  "Good food, good people, clean station.",
  "Many hands make a short rush.",
  "Label it, date it, high-five someone.",
  "Sharp knives, kind words.",
  "Teamwork makes the ticket times work.",
  "If you've got time to lean, tell us a joke.",
  "Every plate has all of us on it.",
  "Heard! See you out there.",
  "Save some fries for the closers.",
];

/** Whole weeks since a fixed Monday-ish date, so weeks count up by one whatever day the store's week starts. */
function weekNumber(weekStart: string) {
  return Math.floor(Date.parse(`${weekStart}T00:00:00Z`) / (7 * 86_400_000));
}

export const posterTheme = (weekStart: string) => THEMES[weekNumber(weekStart) % THEMES.length];
export const posterSignOff = (weekStart: string) => SIGN_OFFS[weekNumber(weekStart) % SIGN_OFFS.length];

/**
 * A food for each person. It comes from the name, so it stays the same week to week, and nobody
 * shares one until the team is bigger than the list. Keys are lowercase names.
 */
export function crewFoods(names: string[]): Map<string, string> {
  const out = new Map<string, string>();
  let taken = new Set<number>();
  for (const name of [...new Set(names.map((n) => n.trim().toLowerCase()))].sort()) {
    if (taken.size === FOODS.length) taken = new Set();
    let i = [...name].reduce((h, c) => (h * 31 + c.codePointAt(0)!) >>> 0, 7) % FOODS.length;
    while (taken.has(i)) i = (i + 1) % FOODS.length;
    taken.add(i);
    out.set(name, FOODS[i]);
  }
  return out;
}

/** "Dec 28 – Jan 3", or "Dec 7 – 13" inside one month. */
export function posterRange(from: string, to: string) {
  const month = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  const day = (d: string) => Number(d.slice(8));
  return `${month(from)} ${day(from)} – ${from.slice(0, 7) === to.slice(0, 7) ? "" : `${month(to)} `}${day(to)}`;
}
