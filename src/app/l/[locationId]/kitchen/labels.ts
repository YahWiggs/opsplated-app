/** Display labels shared by kitchen server pages and client forms. */

export const REASON_LABEL: Record<string, string> = {
  expired: "Expired / past hold time",
  spoiled: "Spoiled",
  dropped: "Dropped / spilled",
  overcooked: "Burnt / overcooked",
  prep_error: "Prep or order mistake",
  customer_return: "Customer return / remake",
  other: "Other",
};

export function rangeLabel(minF: string | null, maxF: string | null) {
  const n = (v: string) => `${Number(v)}°F`;
  if (minF && maxF) return `${n(minF)}–${n(maxF)}`;
  if (maxF) return `${n(maxF)} or below`;
  if (minF) return `${n(minF)} or above`;
  return "No limit";
}

export const REQUEST_KIND_LABEL: Record<string, string> = {
  time_off: "Time off",
  shift_swap: "Shift swap",
  availability: "Availability change",
  other: "Other",
};

export const BUDGET_CATEGORY_LABEL: Record<string, string> = {
  repair: "Repair",
  replacement: "Replacement",
  upgrade: "Upgrade",
  remodel: "Remodel",
  new_equipment: "New equipment",
  uniforms_supplies: "Uniforms / supplies",
  other: "Other",
};

export const BUDGET_PRIORITY_LABEL: Record<string, string> = { urgent: "Urgent", soon: "Soon", later: "Later" };
export const BUDGET_STATUS_LABEL: Record<string, string> = { planned: "Planned", approved: "Approved", purchased: "Purchased", cancelled: "Cancelled" };

export const LOG_CATEGORY_LABEL: Record<string, string> = {
  general: "General",
  food_safety: "Food safety",
  maintenance: "Maintenance / repairs",
  staff: "Staff",
  guest: "Guest / complaint",
  delivery: "Delivery",
  cash: "Cash / safe",
};
