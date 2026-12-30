/** Alerts a store can get by email. Off until a manager turns them on in Settings. */
export const EMAIL_ALERTS = [
  { key: "temp_missed", label: "A temp check was missed" },
  { key: "checklist", label: "A checklist wasn't finished on time" },
  { key: "labor", label: "This week's scheduled labor is over target" },
] as const;

export type EmailAlertKind = (typeof EMAIL_ALERTS)[number]["key"];

/** People one store can send alerts to. */
export const MAX_ALERT_PEOPLE = 3;
/** Emails each person can get from one store in a business day. Alerts found together share one email. */
export const MAX_ALERT_EMAILS_PER_DAY = 4;
