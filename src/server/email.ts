import "server-only";

/** Email is on once a Resend key is set. Without one, the "Forgot password" link is hidden. */
export function emailEnabled(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

export type Email = { to: string; subject: string; text: string; html: string };

export async function sendEmail(email: Email): Promise<void> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json", "User-Agent": "OpsPlated" },
    body: JSON.stringify({ from: process.env.EMAIL_FROM || "OpsPlated <noreply@opsplated.com>", ...email }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

export const RESET_LINK_MINUTES = 60;

export function resetPasswordEmail(to: string, link: string): Email {
  const about = "Someone asked to reset the password for your OpsPlated account.";
  const note = `The link works once and expires in ${RESET_LINK_MINUTES} minutes. If you didn't ask for this, ignore this email and your password stays the same.`;
  return {
    to,
    subject: "Reset your OpsPlated password",
    text: `${about}\n\nChoose a new password here:\n${link}\n\n${note}\n`,
    html: `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#17233d;max-width:480px">
<p>${about}</p>
<p><a href="${link}" style="display:inline-block;background:#f5b63b;color:#17233d;font-weight:bold;text-decoration:none;padding:12px 20px;border-radius:6px">Choose a new password</a></p>
<p style="font-size:14px;color:#5b6478">${note}</p>
</div>`,
  };
}
