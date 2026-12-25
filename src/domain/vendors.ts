/**
 * Vendors every store starts with, so receipts from these stores land on a known vendor
 * instead of creating a new one from whatever the receipt header says ("SAM'S CLUB #6372",
 * "BJ'S WHOLESALE CLUB INC", "FoodServiceDirect.com"...).
 */

export function normalizeVendorName(name: string) {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export interface StandardVendor {
  name: string;
  /** Tested against the normalized name (lowercase, punctuation turned into spaces). */
  pattern: RegExp;
}

export const STANDARD_VENDORS: readonly StandardVendor[] = [
  // "BJ's" alone (or with a store number) or BJ's Wholesale; not "BJ's Restaurant & Brewhouse".
  { name: "BJ's Wholesale Club", pattern: /^(bj s|bjs)( club)?( \d+)?$|\b(bj s|bjs) wholesale\b/ },
  { name: "Sam's Club", pattern: /\b(sam s|sams) ?club\b|\bsamsclub\b/ },
  { name: "Restaurant Depot", pattern: /\brestaurant ?depot\b/ },
  { name: "FoodServiceDirect", pattern: /\bfood ?service ?direct\b|\bfoodservicedirect\b/ },
];

/** The standard vendor a receipt's vendor name belongs to, if any. */
export function matchStandardVendor(rawName: string | null | undefined): StandardVendor | null {
  if (!rawName) return null;
  const n = normalizeVendorName(rawName);
  if (!n) return null;
  return STANDARD_VENDORS.find((v) => v.pattern.test(n)) ?? null;
}
