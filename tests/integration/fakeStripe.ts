import { createServer, IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A tiny in-memory stand-in for the parts of Stripe's API the app uses. SYNTHETIC data only.
 * Opening a checkout URL completes it, like a customer who entered a card.
 */
type Obj = Record<string, unknown> & { id: string };

function nest(body: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of new URLSearchParams(body)) {
    const path = key.split(/\[|\]\[?/).filter(Boolean);
    let at = out;
    path.slice(0, -1).forEach((p) => (at = (at[p] ??= {}) as Record<string, unknown>));
    at[path[path.length - 1]] = value;
  }
  return out;
}

export async function startFakeStripe(port = 0) {
  let n = 0;
  const products = new Map<string, Obj>();
  const prices: Obj[] = [];
  const customers: Obj[] = [];
  const subscriptions: Obj[] = [];
  const sessions: Obj[] = [];
  const portals: Obj[] = [];
  const id = (p: string) => `${p}_${++n}`;
  let base = "";

  function complete(sessionId: string) {
    const s = sessions.find((x) => x.id === sessionId)!;
    if (s.status !== "open") throw new Error(`session is ${s.status}`);
    s.status = "complete";
    const p = s.params as { customer: string; line_items: Record<string, { price: string; quantity: string }>; subscription_data: { trial_period_days?: string } };
    const now = Math.floor(Date.now() / 1000);
    const days = Number(p.subscription_data.trial_period_days ?? 0);
    const end = now + (days || 30) * 86400;
    const line = p.line_items["0"];
    const sub: Obj = {
      id: id("sub"), object: "subscription", customer: p.customer, status: days ? "trialing" : "active", created: now + n,
      trial_end: days ? end : null, cancel_at: null, cancel_at_period_end: false,
      items: { object: "list", data: [{ id: id("si"), quantity: Number(line.quantity), price: prices.find((x) => x.id === line.price), current_period_start: now, current_period_end: end }] },
    };
    subscriptions.push(sub);
    return { session: s, sub };
  }

  async function handle(req: IncomingMessage): Promise<{ status?: number; json?: unknown; location?: string }> {
    let body = "";
    for await (const c of req) body += c;
    const url = new URL(req.url!, "http://x");
    const q = url.searchParams;
    const b = nest(body);
    const route = `${req.method} ${url.pathname}`;
    const list = (data: unknown[]) => ({ json: { object: "list", has_more: false, data } });
    if (route.startsWith("GET /pay/")) {
      const { session } = complete(url.pathname.slice(5));
      return { status: 303, location: (session.params as { success_url: string }).success_url };
    }
    if (route.startsWith("GET /v1/products/")) {
      const p = products.get(url.pathname.split("/")[3]);
      return p ? { json: p } : { status: 404, json: { error: { type: "invalid_request_error", code: "resource_missing", message: "No such product" } } };
    }
    if (route === "POST /v1/products") {
      products.set(b.id as string, b as Obj);
      return { json: b };
    }
    if (route === "GET /v1/prices") return list(prices.filter((p) => p.lookup_key === (q.get("lookup_keys[0]") ?? q.get("lookup_keys[]"))));
    if (route === "POST /v1/prices") {
      for (const p of prices) if (p.lookup_key === b.lookup_key) p.lookup_key = null;
      const p = { ...b, id: id("price"), unit_amount: Number(b.unit_amount) } as Obj;
      prices.push(p);
      return { json: p };
    }
    if (route === "POST /v1/customers") {
      const c = { ...b, id: id("cus") } as Obj;
      customers.push(c);
      return { json: c };
    }
    if (route === "GET /v1/subscriptions") return list(subscriptions.filter((s) => s.customer === q.get("customer")));
    if (route === "GET /v1/checkout/sessions") return list(sessions.filter((s) => s.customer === q.get("customer") && s.status === q.get("status")));
    if (route === "POST /v1/checkout/sessions") {
      const sid = id("cs");
      const s: Obj = { id: sid, object: "checkout.session", customer: b.customer, status: "open", url: `${base}/pay/${sid}`, params: b };
      sessions.push(s);
      return { json: s };
    }
    const expire = url.pathname.match(/^\/v1\/checkout\/sessions\/(\w+)\/expire$/);
    if (expire) {
      const s = sessions.find((x) => x.id === expire[1])!;
      s.status = "expired";
      return { json: s };
    }
    if (route === "GET /v1/billing_portal/configurations") return list(portals);
    if (route === "POST /v1/billing_portal/configurations") {
      const c = { ...b, id: id("bpc") } as Obj;
      portals.push(c);
      return { json: c };
    }
    if (route === "POST /v1/billing_portal/sessions") return { json: { id: id("bps"), url: b.return_url } };
    return { status: 404, json: { error: { type: "invalid_request_error", message: `fake Stripe has no ${route}` } } };
  }

  const server = createServer(async (req, res) => {
    try {
      const r = await handle(req);
      res.writeHead(r.status ?? 200, { "content-type": "application/json", ...(r.location ? { location: r.location } : {}) });
      res.end(JSON.stringify(r.json ?? {}));
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { type: "invalid_request_error", message: String(e) } }));
    }
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, products, prices, customers, subscriptions, sessions, portals, complete, close: () => new Promise((r) => server.close(r)) };
}
