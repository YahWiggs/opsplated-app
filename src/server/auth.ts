import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins/two-factor";
import { headers } from "next/headers";
import { after } from "next/server";
import { getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { emailEnabled, RESET_LINK_MINUTES, resetPasswordEmail, sendEmail } from "@/server/email";
import { clearTemporaryPassword } from "@/server/services/team";

/**
 * Better Auth's own link uses BETTER_AUTH_URL, which isn't the address people know. Send them back to
 * the site they asked from instead; Better Auth has already checked it against the trusted origins.
 */
function resetLink(url: string, token: string): string {
  const askedFrom = new URL(url).searchParams.get("callbackURL") || "/";
  const link = new URL("/reset-password", new URL(askedFrom, url));
  link.searchParams.set("token", token);
  return link.href;
}

function createAuth() {
  return betterAuth({
    appName: "OpsPlated",
    secret: process.env.BETTER_AUTH_SECRET,
    baseURL: process.env.BETTER_AUTH_URL,
    database: drizzleAdapter(getDb(), { provider: "pg", schema }),
    user: {
      additionalFields: {
        mustChangePassword: { type: "boolean", required: false, defaultValue: false, input: false },
      },
    },
    // The app has no "change my name" page, and the schedule matches logins to the roster by name,
    // so a login can't rename itself into someone else's shifts.
    disabledPaths: ["/update-user"],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: RESET_LINK_MINUTES * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: emailEnabled()
        ? async ({ user, url, token }) => {
            // Sent after the response, so its timing doesn't reveal whether the address has an account.
            after(() => sendEmail(resetPasswordEmail(user.email, resetLink(url, token))).catch((e) => console.error("[email] password reset", e)));
          }
        : undefined,
      // They picked this password themselves, so a temporary one no longer needs replacing.
      onPasswordReset: async ({ user }) => clearTemporaryPassword(getDb(), user.id),
    },
    session: {
      expiresIn: 60 * 60 * 24 * 14,
      updateAge: 60 * 60 * 24,
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 5 },
        "/request-password-reset": { window: 600, max: 5 },
        "/reset-password": { window: 60, max: 5 },
        "/two-factor/*": { window: 60, max: 5 },
      },
    },
    advanced: {
      // The default in production, spelled out because Better Auth turns it off under test.
      disableOriginCheck: false,
      useSecureCookies: process.env.NODE_ENV === "production",
    },
    plugins: [twoFactor({ issuer: "OpsPlated" }), nextCookies()],
  });
}

type Auth = ReturnType<typeof createAuth>;
const g = globalThis as unknown as { __opsplatedAuth?: Auth };

export function getAuth(): Auth {
  if (!g.__opsplatedAuth) g.__opsplatedAuth = createAuth();
  return g.__opsplatedAuth;
}

export async function getSessionUser() {
  const session = await getAuth().api.getSession({ headers: await headers() });
  return session?.user ?? null;
}

/** For public pages, which must render even if the database is unreachable. */
export async function isSignedIn(): Promise<boolean> {
  try {
    return Boolean(await getSessionUser());
  } catch {
    return false;
  }
}
