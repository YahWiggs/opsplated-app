export function usd(v: string | null | undefined, digits = 2) {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  // Display only. All arithmetic happens server-side in Decimal.
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function pct(v: string | null | undefined) {
  return v === null || v === undefined ? "—" : `${v}%`;
}

export function shortDate(d: string | null | undefined) {
  if (!d) return "—";
  const [y, m, day] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function weekLabel(start: string, end: string) {
  return `${shortDate(start)} – ${shortDate(end)}`;
}

/** "Dec 7", "Week Dec 1–Dec 7" or "Period Aug 17–Aug 31". Multi-day periods are never shown as days. */
export function periodLabel(p: { granularity: string; startDate: string; endDate: string }) {
  if (p.granularity === "daily") return shortDate(p.startDate);
  return `${p.granularity === "weekly" ? "Week" : "Period"} ${shortDate(p.startDate)}–${shortDate(p.endDate)}`;
}

export const STATUS_LABEL: Record<string, { text: string; tone: "" | "ok" | "bad" | "warn" }> = {
  uploaded: { text: "Queued", tone: "" },
  extracting: { text: "Reading", tone: "" },
  needs_review: { text: "Needs review", tone: "warn" },
  approved: { text: "Approved", tone: "ok" },
  posted: { text: "Posted", tone: "ok" },
  failed: { text: "Couldn't read", tone: "bad" },
  duplicate: { text: "Possible duplicate", tone: "bad" },
  replaced: { text: "Replaced", tone: "" },
  rejected: { text: "Rejected", tone: "" },
};

export function StatusPill({ status }: { status: string }) {
  const s = STATUS_LABEL[status] ?? { text: status, tone: "" };
  return <span className={`pill ${s.tone}`}>{s.text}</span>;
}
