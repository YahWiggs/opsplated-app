"use client";
import { useState } from "react";
import s from "./toolkit.module.css";

const money0 = (v: number) => (v < 0 ? "-" : "") + "$" + Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 });
const money2 = (v: number) =>
  (v < 0 ? "-" : "") + "$" + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct1 = (v: number) => (v * 100).toFixed(1) + "%";
/** Positive number or 0, as the workbook treats blanks. */
const pos = (raw: string) => {
  const v = parseFloat(raw);
  return Number.isFinite(v) && v > 0 ? v : 0;
};

type StampState = "ok" | "bad" | "idle";

function Stamp({ state, text }: { state: StampState; text: string }) {
  return (
    <div key={state + text} className={s.stamp} data-state={state}>
      {text}
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  prefix,
  suffix,
  step,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  prefix?: string;
  suffix?: string;
  step?: string;
}) {
  return (
    <label className={s.trow}>
      <span className={s.lab}>{label}</span>
      <span className={s.dots} />
      {prefix && <span className={s.unit}>{prefix}</span>}
      <input type="number" inputMode="decimal" min="0" step={step ?? "any"} value={value} onChange={(e) => onChange(e.target.value)} />
      {suffix && <span className={s.unit}>{suffix}</span>}
    </label>
  );
}

function Kv({ k, v }: { k: string; v: string }) {
  return (
    <div className={s.kv}>
      <span>{k}</span>
      <b>{v}</b>
    </div>
  );
}

function Ticket({ title, tag, children }: { title: string; tag: string; children: React.ReactNode }) {
  return (
    <article className={s.tk}>
      <div className={s.ticket}>
        <div className={s.th}>
          <h3>{title}</h3>
          <span>{tag}</span>
        </div>
        {children}
      </div>
    </article>
  );
}

function LaborTicket() {
  const [v, setV] = useState({ sales: "38000", hours: "560", wage: "13.5", sal: "1800", burden: "12", target: "27" });
  const f = (k: keyof typeof v) => (x: string) => setV((o) => ({ ...o, [k]: x }));
  const sales = pos(v.sales), hours = pos(v.hours), wage = pos(v.wage), sal = pos(v.sal);
  const b = pos(v.burden) / 100, target = pos(v.target) / 100;
  const total = (hours * wage + sal) * (1 + b);
  const pct = sales > 0 ? total / sales : 0;
  const budget = sales * target;
  const afford = wage > 0 ? (budget - sal * (1 + b)) / (wage * (1 + b)) : 0;
  const cut = Math.max(0, hours - Math.max(0, afford));
  const stamp: [StampState, string] = sales <= 0 ? ["idle", "Enter sales"] : pct > target ? ["bad", "Over target"] : ["ok", "On target"];
  return (
    <Ticket title="Labor check" tag="per week">
      <Field label="Net sales" prefix="$" value={v.sales} onChange={f("sales")} />
      <Field label="Hourly hours" value={v.hours} onChange={f("hours")} />
      <Field label="Average wage" prefix="$" step="0.25" value={v.wage} onChange={f("wage")} />
      <Field label="Manager pay" prefix="$" value={v.sal} onChange={f("sal")} />
      <Field label="Tax and benefits" suffix="%" value={v.burden} onChange={f("burden")} />
      <Field label="Target labor" suffix="%" value={v.target} onChange={f("target")} />
      <div className={s.result} role="status" aria-live="polite">
        <Stamp state={stamp[0]} text={stamp[1]} />
        <div className={s.big}>
          {pct1(pct)}
          <small>labor cost as % of sales</small>
        </div>
        <div className={s.kvs}>
          <Kv k="Labor cost" v={money0(total)} />
          <Kv k="Budget at target" v={money0(budget)} />
          <Kv k="Hours to cut" v={cut.toFixed(1)} />
          <Kv k="Sales per labor hr" v={hours > 0 ? money2(sales / hours) : "$0.00"} />
        </div>
      </div>
      <p className={s.tnote}>Use your owner&apos;s target if you have one.</p>
    </Ticket>
  );
}

function MenuTicket() {
  const [v, setV] = useState({ cost: "3.45", target: "30", price: "11.99" });
  const f = (k: keyof typeof v) => (x: string) => setV((o) => ({ ...o, [k]: x }));
  const cost = pos(v.cost), target = pos(v.target) / 100, price = pos(v.price);
  const need = target > 0 ? cost / target : 0;
  const fc = price > 0 ? cost / price : 0;
  const stamp: [StampState, string] =
    cost <= 0 || price <= 0 ? ["idle", "Enter a price"] : fc <= target ? ["ok", "On target"] : ["bad", "Review"];
  return (
    <Ticket title="Menu price" tag="per plate">
      <Field label="Cost per portion" prefix="$" step="0.05" value={v.cost} onChange={f("cost")} />
      <Field label="Target food cost" suffix="%" value={v.target} onChange={f("target")} />
      <Field label="Current price" prefix="$" step="0.05" value={v.price} onChange={f("price")} />
      <div className={s.result} role="status" aria-live="polite">
        <Stamp state={stamp[0]} text={stamp[1]} />
        <div className={s.big}>
          {money2(need)}
          <small>price needed to hit your target</small>
        </div>
        <div className={s.kvs}>
          <Kv k="Food cost at your price" v={price > 0 ? pct1(fc) : "--"} />
          <Kv k="Profit per plate" v={price > 0 ? money2(price - cost) : "--"} />
          <Kv k="Price gap" v={price > 0 ? money2(Math.max(0, need - price)) : "--"} />
        </div>
      </div>
      <p className={s.tnote}>A few cents per plate, sold hundreds of times, adds up.</p>
    </Ticket>
  );
}

const CHECKS = [
  { n: "Cold holding or cooler", min: null, max: 41, rule: "41°F or below", act: "Move product to a working cooler and call for service." },
  { n: "Freezer", min: null, max: 0, rule: "0°F or below", act: "Check the door seal and the unit. 0°F is a common standard, not an FDA limit." },
  { n: "Hot holding", min: 135, max: null, rule: "135°F or above", act: "Reheat to 165°F, then re-check and log it." },
  { n: "Cooked poultry", min: 165, max: null, rule: "165°F or above", act: "Keep cooking, then re-check." },
  { n: "Cooked ground meat", min: 155, max: null, rule: "155°F or above", act: "Keep cooking, then re-check." },
  { n: "Whole cuts and seafood", min: 145, max: null, rule: "145°F or above", act: "Keep cooking, then re-check." },
  { n: "Reheated food", min: 165, max: null, rule: "165°F or above", act: "Keep heating, then re-check." },
] as const;

function TempTicket() {
  const [type, setType] = useState(2);
  const [raw, setRaw] = useState("128");
  const c = CHECKS[type];
  const t = raw === "" ? null : parseFloat(raw);
  const valid = t !== null && Number.isFinite(t);
  let body: React.ReactNode;
  let stamp: [StampState, string];
  if (!valid) {
    stamp = ["idle", "Enter a reading"];
    body = (
      <>
        <div className={s.big}>
          --<small>{c.rule}</small>
        </div>
        <div className={s.kvs}>
          <div className={s.kv}>Enter a reading.</div>
        </div>
      </>
    );
  } else {
    const ok = (c.min === null || t >= c.min) && (c.max === null || t <= c.max);
    const d = c.min !== null ? t - c.min : c.max! - t;
    const word = c.min !== null ? (d >= 0 ? "above" : "below") : d >= 0 ? "under" : "over";
    const lim = c.min !== null ? c.min : c.max;
    stamp = ok ? ["ok", "Pass"] : ["bad", "Fail"];
    body = (
      <>
        <div className={s.big}>
          {t}°F<small>{c.rule}</small>
        </div>
        <div className={s.kvs}>
          <div className={s.kv}>
            {Math.abs(d)}°F {word} the {lim}°F limit
          </div>
        </div>
        <p className={s.tnote}>{ok ? "In range. Log it and move on." : "Fix it, then write down what you did. " + c.act}</p>
      </>
    );
  }
  return (
    <Ticket title="Temp check" tag="degrees F">
      <label className={`${s.trow} ${s.full}`}>
        <span className={s.lab}>What are you checking?</span>
        <select value={type} onChange={(e) => setType(Number(e.target.value))}>
          {CHECKS.map((x, i) => (
            <option key={x.n} value={i}>
              {x.n}
            </option>
          ))}
        </select>
      </label>
      <label className={s.trow}>
        <span className={s.lab}>Reading</span>
        <span className={s.dots} />
        <input type="number" inputMode="decimal" step="1" value={raw} onChange={(e) => setRaw(e.target.value)} />
        <span className={s.unit}>°F</span>
      </label>
      <div className={s.result} role="status" aria-live="polite">
        <Stamp state={stamp[0]} text={stamp[1]} />
        {body}
      </div>
      <p className={s.tnote}>Limits follow common FDA Food Code minimums. Your health department may differ.</p>
    </Ticket>
  );
}

function CateringTicket() {
  const [v, setV] = useState({ people: "35", cost: "4.2", target: "30", pack: "0.6", fee: "25", extra: "60" });
  const f = (k: keyof typeof v) => (x: string) => setV((o) => ({ ...o, [k]: x }));
  const p = pos(v.people), cost = pos(v.cost), target = pos(v.target) / 100, pack = pos(v.pack), fee = pos(v.fee), extra = pos(v.extra);
  const food = target > 0 ? (p * cost) / target : 0;
  const quote = food + p * pack + fee;
  const mycost = p * cost + p * pack + extra;
  const profit = quote - mycost;
  const stamp: [StampState, string] =
    p <= 0 || cost <= 0 ? ["idle", "Enter a count"] : profit < 0 ? ["bad", "Loses money"] : ["ok", "Profitable"];
  return (
    <Ticket title="Catering quote" tag="per order">
      <Field label="People" value={v.people} onChange={f("people")} />
      <Field label="Cost per person" prefix="$" step="0.05" value={v.cost} onChange={f("cost")} />
      <Field label="Target food cost" suffix="%" value={v.target} onChange={f("target")} />
      <Field label="Packaging each" prefix="$" step="0.05" value={v.pack} onChange={f("pack")} />
      <Field label="Delivery fee" prefix="$" value={v.fee} onChange={f("fee")} />
      <Field label="Labor + driver" prefix="$" value={v.extra} onChange={f("extra")} />
      <div className={s.result} role="status" aria-live="polite">
        <Stamp state={stamp[0]} text={stamp[1]} />
        <div className={s.big}>
          {money0(quote)}
          <small>quote to send the customer</small>
        </div>
        <div className={s.kvs}>
          <Kv k="Per person" v={p > 0 ? money2(quote / p) : "--"} />
          <Kv k="Your total cost" v={money0(mycost)} />
          <Kv k="Your profit" v={money0(profit)} />
          <Kv k="Margin" v={quote > 0 ? pct1(profit / quote) : "--"} />
        </div>
      </div>
      <p className={s.tnote}>The workbook also keeps a menu of items and the deposit due.</p>
    </Ticket>
  );
}

export function Calculators() {
  return (
    <>
      <div className={s.rail} aria-hidden="true" />
      <div className={s.tickets}>
        <LaborTicket />
        <MenuTicket />
        <TempTicket />
        <CateringTicket />
      </div>
    </>
  );
}
