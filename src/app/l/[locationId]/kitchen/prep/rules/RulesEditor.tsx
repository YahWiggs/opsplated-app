"use client";
import { useState } from "react";
import { assumedShareBy } from "@/domain/inventory/prepEstimate";
import type { PrepRuleView } from "@/server/services/prepSheets";
import type { KitchenResult } from "../../actions";
import { ActionForm } from "../../ui";

const hasRule = (r: PrepRuleView) => !!(r.coverUntil || r.packQuantity || r.maxNeed || r.minNeed || r.minNeedWeekend || r.cushionPct || r.fixedNeed || r.shelfLifeHours);

export function ruleSummary(r: PrepRuleView): string {
  const parts: string[] = [];
  const unit = r.packQuantity || (r.fixedNeed && r.packLabel) ? r.packLabel || "pack" : r.unit;
  if (r.fixedNeed) parts.push(`always ${r.fixedNeed} ${unit}`);
  else if (r.coverUntil === "day") parts.push("enough for the day");
  else if (r.coverUntil) parts.push(`enough until ${clock(r.coverUntil)} (${r.coverShare}% of the day)`);
  if (r.packQuantity) parts.push(`in ${r.packQuantity} ${r.packUnit} ${r.packLabel || "packs"}`);
  if (r.minNeed) parts.push(`at least ${r.minNeed} on weekdays`);
  if (r.minNeedWeekend) parts.push(`at least ${r.minNeedWeekend} on weekends`);
  if (r.cushionPct) parts.push(`${r.cushionPct}% cushion`);
  if (r.maxNeed) parts.push(`at most ${r.maxNeed} ${unit}`);
  if (r.shelfLifeHours) parts.push(`${r.shelfLifeHours} hr shelf life`);
  return parts.join(", ");
}

export function clock(t: string) {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}

/** Pick an item and set how much of it the prep sheet should call for. */
export function RulesEditor({ action, items }: { action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>; items: PrepRuleView[] }) {
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const q = filter.trim().toLowerCase();
  const withRules = items.filter(hasRule);
  const current = items.find((i) => i.key === picked) ?? null;
  const matches = q ? items.filter((i) => i.name.toLowerCase().includes(q)).slice(0, 30) : [];
  return (
    <div className="stack">
      <div className="card stack">
        <h2 style={{ margin: 0 }}>Items with their own rule</h2>
        {withRules.length ? (
          <ul className="stack" style={{ listStyle: "none", padding: 0, margin: 0, gap: 6 }}>
            {withRules.map((r) => (
              <li key={r.key} className="spread">
                <span><strong>{r.name}</strong> <span className="small muted">{ruleSummary(r)}</span>{r.packProblem && <span className="small" style={{ color: "var(--danger, #b42318)" }}> · pack size can&apos;t be converted to {r.unit}</span>}</span>
                <button type="button" className="btn small secondary" onClick={() => setPicked(r.key)}>Edit</button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">None yet. Every item follows the store estimate settings.</p>
        )}
      </div>
      <div className="card stack">
        <h2 style={{ margin: 0 }}>Add or change a rule</h2>
        <input type="search" placeholder="Find an item, like cookie or soup" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find an item" style={{ maxWidth: 360 }} />
        {matches.length > 0 && (
          <div className="row" style={{ flexWrap: "wrap" }}>
            {matches.map((m) => (
              <button key={m.key} type="button" className={`btn small ${m.key === picked ? "" : "secondary"}`} onClick={() => setPicked(m.key)}>{m.name}</button>
            ))}
          </div>
        )}
      </div>
      {current && <RuleForm key={current.key} action={action} item={current} onDone={() => setPicked(null)} />}
    </div>
  );
}

function RuleForm({ action, item }: { action: (p: KitchenResult, f: FormData) => Promise<KitchenResult>; item: PrepRuleView; onDone: () => void }) {
  const initialMode = item.fixedNeed ? "fixed" : item.coverUntil === "day" ? "day" : item.coverUntil ? "until" : "";
  const [mode, setMode] = useState(initialMode);
  const [until, setUntil] = useState(item.coverUntil && item.coverUntil !== "day" ? item.coverUntil : "13:00");
  const [share, setShare] = useState(item.coverShare ?? String(assumedShareBy(until)));
  const cover = mode === "day" ? "day" : mode === "until" ? until : "";
  return (
    <ActionForm action={action} submitLabel={`Save rule for ${item.name}`} className="card stack">
      <h2 style={{ margin: 0 }}>{item.name} <span className="small muted">counted in {item.unit}</span></h2>
      <input type="hidden" name="nodeKey" value={item.key} />
      <input type="hidden" name="cover" value={cover} />
      <label className="field">
        How much should the sheet call for?
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="">Store setting (today and into tomorrow)</option>
          <option value="until">Only today, until a time (bake fresh after)</option>
          <option value="day">Only today, all day</option>
          <option value="fixed">The same amount every day</option>
        </select>
      </label>
      {mode === "until" && (
        <div className="grid2">
          <label className="field">Last until<input type="time" value={until} onChange={(e) => { setUntil(e.target.value); setShare(String(assumedShareBy(e.target.value))); }} required /></label>
          <label className="field">Share of the day&apos;s sales by then (%)<input className="num" name="coverShare" inputMode="decimal" value={share} onChange={(e) => setShare(e.target.value)} required /></label>
        </div>
      )}
      {mode === "until" && <p className="small muted">We don&apos;t have sales by hour, so the share starts from an estimate for a lunch-heavy store (45% by 1 PM, 60% by 2 PM, 67% by 3 PM). Change it if your day runs differently.</p>}
      {mode === "fixed" ? (
        <div className="grid2">
          <label className="field">Amount every day<input className="num" name="fixedNeed" inputMode="decimal" defaultValue={item.fixedNeed ?? ""} required /></label>
          <label className="field">Counted in (optional, like bag)<input name="packLabel" defaultValue={item.packLabel ?? ""} placeholder={item.unit} /></label>
        </div>
      ) : (
        <>
          <p className="small muted" style={{ margin: 0 }}>Count it in packs instead of {item.unit} (optional). The sheet rounds up to whole packs.</p>
          <div className="grid2">
            <label className="field">Pack size<input className="num" name="packQuantity" inputMode="decimal" defaultValue={item.packQuantity ?? ""} placeholder="0.5" /></label>
            <label className="field">Pack unit<input name="packUnit" defaultValue={item.packUnit ?? ""} placeholder="gal" /></label>
            <label className="field">Pack is called<input name="packLabel" defaultValue={item.packLabel ?? ""} placeholder="bag" /></label>
            <label className="field">Most to have (optional)<input className="num" name="maxNeed" inputMode="decimal" defaultValue={item.maxNeed ?? ""} placeholder="2" /></label>
          </div>
          <p className="small muted" style={{ margin: 0 }}>Never call for less than (optional). The sheet uses the sales estimate when it&apos;s higher.</p>
          <div className="grid2">
            <label className="field">Minimum Mon to Fri<input className="num" name="minNeed" inputMode="decimal" defaultValue={item.minNeed ?? ""} /></label>
            <label className="field">Minimum Sat and Sun<input className="num" name="minNeedWeekend" inputMode="decimal" defaultValue={item.minNeedWeekend ?? ""} placeholder="Same as weekdays" /></label>
          </div>
          <label className="field" style={{ maxWidth: 240 }}>Cushion for this item (%, optional)<input className="num" name="cushionPct" inputMode="decimal" defaultValue={item.cushionPct ?? ""} placeholder="Store setting" /></label>
        </>
      )}
      <label className="field" style={{ maxWidth: 240 }}>Shelf life (hours, optional)<input className="num" name="shelfLifeHours" inputMode="numeric" defaultValue={item.shelfLifeHours ?? ""} /></label>
      <p className="small muted">To remove the rule, pick Store setting and clear every box, then save.</p>
    </ActionForm>
  );
}
