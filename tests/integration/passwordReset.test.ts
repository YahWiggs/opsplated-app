import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { rateLimit, session, user, verification } from "@/db/schema";
import { freshDb } from "./setup";

// All data in this file is SYNTHETIC. No email leaves the machine: fetch is replaced.

const background: Promise<unknown>[] = [];
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (task: () => Promise<unknown>) => void background.push(task()) }));
let db: Db;
let close: () => Promise<void>;
vi.mock("@/db/client", async (original) => ({ ...(await original<typeof import("@/db/client")>()), getDb: () => db }));

const EMAIL = "owner@example.test";
const OLD = "old password 1";
const NEW = "new password 2";
let handler: (req: Request) => Promise<Response>;
let sent: { url: string; body: { to: string; from: string; text: string; html: string } }[] = [];

const post = (path: string, body: object, origin = "https://opsplated.test") =>
  handler(new Request(`https://staging.test/api/auth${path}`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) }));
const ask = (email: string, site = "https://opsplated.test") => post("/request-password-reset", { email, redirectTo: `${site}/reset-password` });
const signIn = async (password: string) => (await post("/sign-in/email", { email: EMAIL, password })).status;
async function newLink(): Promise<URL> {
  expect((await ask(EMAIL)).status).toBe(200);
  await Promise.all(background);
  return new URL(sent.at(-1)!.body.text.match(/https:\S+/)![0]);
}

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_SECRET", "synthetic-secret-for-tests-only-0123456789");
  vi.stubEnv("BETTER_AUTH_URL", "https://staging.test");
  vi.stubEnv("BETTER_AUTH_TRUSTED_ORIGINS", "https://opsplated.test");
  vi.stubEnv("RESEND_API_KEY", "re_synthetic");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json({ id: "email_1" });
  });
  ({ db, close } = await freshDb());
  handler = (await import("@/server/auth")).getAuth().handler;
  expect((await post("/sign-up/email", { email: EMAIL, password: OLD, name: "Synthetic Owner" })).status).toBe(200);
});

beforeEach(async () => {
  sent = [];
  background.length = 0;
  await db.delete(rateLimit);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await close();
});

it("emails a link to the site the person asked from, and says the same for unknown addresses", async () => {
  const link = await newLink();
  expect(link.origin + link.pathname).toBe("https://opsplated.test/reset-password");
  expect(sent[0]).toMatchObject({ url: "https://api.resend.com/emails", body: { to: EMAIL, from: "OpsPlated <noreply@opsplated.com>" } });
  expect(sent[0].body.html).toContain(link.href);

  const known = await (await ask(EMAIL)).json();
  const unknown = await ask("nobody@example.test");
  expect(unknown.status).toBe(200);
  expect(await unknown.json()).toEqual(known);
  await Promise.all(background);
  expect(sent.every((m) => m.body.to === EMAIL)).toBe(true);
});

it("won't send a link to a site that isn't ours", async () => {
  expect((await ask(EMAIL, "https://evil.test")).status).toBe(403);
  await Promise.all(background);
  expect(sent).toHaveLength(0);
});

it("changes the password once, signs out every device and clears a temporary password", async () => {
  await db.update(user).set({ mustChangePassword: true }).where(eq(user.email, EMAIL));
  expect(await signIn(OLD)).toBe(200);
  const token = (await newLink()).searchParams.get("token")!;
  expect((await post("/reset-password", { token, newPassword: "short" })).status).toBe(400);
  expect((await post("/reset-password", { token, newPassword: NEW })).status).toBe(200);

  expect(await db.select().from(session)).toHaveLength(0);
  expect((await db.select().from(user).where(eq(user.email, EMAIL)))[0].mustChangePassword).toBe(false);
  expect(await signIn(OLD)).toBe(401);
  expect(await signIn(NEW)).toBe(200);
  expect((await post("/reset-password", { token, newPassword: "third password 3" })).status).toBe(400);
});

it("refuses an expired link", async () => {
  const token = (await newLink()).searchParams.get("token")!;
  await db.update(verification).set({ expiresAt: new Date(Date.now() - 1000) });
  expect((await post("/reset-password", { token, newPassword: "third password 3" })).status).toBe(400);
  expect(await signIn(NEW)).toBe(200);
});

it("limits how many emails one person can ask for", async () => {
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await ask(EMAIL)).status);
  expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
});
