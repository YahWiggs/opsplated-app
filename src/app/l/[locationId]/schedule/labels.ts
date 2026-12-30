/** Labels shared by schedule server pages and client forms. */
export const REQUEST_KIND_LABEL: Record<string, string> = {
  time_off: "Time off",
  shift_swap: "Shift swap",
  availability: "Availability change",
  other: "Other",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Week of Dec 14" for a YYYY-MM-DD date. */
export const weekLabel = (date: string) => `Week of ${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8))}`;
