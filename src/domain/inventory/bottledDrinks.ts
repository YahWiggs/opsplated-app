/**
 * Bottled and canned drinks sold one for one: each sale uses one unit from inventory.
 * Each becomes a beverage ingredient counted in "each", a menu recipe that uses one of it,
 * and POS names that ring it up are linked to that recipe.
 */

export interface BottledDrink {
  key: string;
  /** Ingredient and menu recipe name. */
  name: string;
  /** Tested against the normalized POS name. */
  pattern: RegExp;
}

// Order matters: Smart Water and Vitamin Water are checked before plain bottled water.
export const BOTTLED_DRINKS: readonly BottledDrink[] = [
  { key: "smart-water", name: "Smart Water", pattern: /smart ?water/ },
  { key: "vitamin-water", name: "Vitamin Water", pattern: /vitamin ?water/ },
  { key: "bottled-water", name: "Bottled water", pattern: /bottled? ?-? ?(water|dasani|aquafina)|^(bottled )?water$|dasani|aquafina/ },
  { key: "powerade", name: "Powerade (bottle)", pattern: /powerade/ },
  { key: "mexican-coke", name: "Mexican Coke", pattern: /mexican ?coke|coke ?mexican|coca ?-? ?cola ?(de )?mexico/ },
  { key: "mexican-sprite", name: "Mexican Sprite", pattern: /mexican ?sprite|sprite ?mexican/ },
  { key: "fanta", name: "Fanta (bottle)", pattern: /bottled? ?-? ?fanta|fanta.*\b\d+ ?oz\b/ },
  { key: "monster", name: "Monster Energy", pattern: /\bmonster\b/ },
];

/**
 * Fountain drinks and modifier lines share flavor names with bottles
 * ("Fountain Soda-Powerade", "Mod-Fountain Soda-Vitamin Water") but are poured, not bottled.
 */
const NOT_BOTTLED = /fountain|^mod ?-|\bkids?\b|\bcup\b/;

export function matchBottledDrink(posName: string): BottledDrink | null {
  const n = posName.trim().toLowerCase().replace(/\s+/g, " ");
  if (!n || NOT_BOTTLED.test(n)) return null;
  return BOTTLED_DRINKS.find((d) => d.pattern.test(n)) ?? null;
}
