"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition, type DragEvent } from "react";
import { DAY_NOTE_LABEL, shortRange } from "@/domain/schedule";
import type { AutoFillReport, AutoFillSource } from "@/server/services/autofill";
import { AutoFillModal, AutoFillSummary } from "./AutoFill";
import {
  autoFillWeekAction,
  clearWeekAction,
  copyWeekAction,
  deleteDayNoteAction,
  deleteShiftAction,
  moveShiftAction,
  pickUpShiftAction,
  publishWeekAction,
  saveDayNoteAction,
  saveShiftAction,
  saveWeekNoteAction,
  setSalesEstimateAction,
  undoAutoFillAction,
  type ScheduleResult,
} from "./actions";
import type { BoardData, BoardNote, BoardShift } from "./boardTypes";
import { Modal } from "./Modal";

const money = (v: number | null, digits = 0) => (v === null ? "—" : v.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits }));
const hrs = (v: number) => (Math.round(v * 100) / 100).toString();

type ShiftDraft = { id: string | null; employeeName: string; position: string; shiftDate: string; startTime: string; endTime: string; breakMinutes: string; notes: string };
type NoteDraft = { id: string | null; noteDate: string; kind: string; title: string; details: string; atTime: string; headcount: string };

export function WeekBoard({ data: d }: { data: BoardData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ScheduleResult>(null);
  const [shift, setShift] = useState<ShiftDraft | null>(null);
  const [note, setNote] = useState<NoteDraft | null>(null);
  const [viewNote, setViewNote] = useState<BoardNote | null>(null);
  const [filter, setFilter] = useState<string>("");
  const [onlyMe, setOnlyMe] = useState(false);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [editingWeekNote, setEditingWeekNote] = useState(false);
  const [weekNote, setWeekNote] = useState(d.weekNote ?? "");
  const [salesEdit, setSalesEdit] = useState<{ date: string; value: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [filling, setFilling] = useState(false);
  const [draft, setDraft] = useState<{ week: string; report: AutoFillReport } | null>(null);

  const act = (fn: () => Promise<ScheduleResult>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      setToast(r);
      if (r?.ok) after?.();
    });

  const autoFill = (source: AutoFillSource) =>
    start(async () => {
      const r = await autoFillWeekAction(d.locationId, d.weekStart, source);
      setFilling(false);
      const report = r?.ok && "report" in r ? r.report : undefined;
      setToast(report ? null : r);
      setDraft(report ? { week: d.weekStart, report } : null);
    });
  const autoCount = d.shifts.filter((s) => s.auto).length;

  const shiftsFor = (name: string | null, date: string) =>
    d.shifts.filter((s) => (name === null ? !s.employeeName : s.employeeName?.toLowerCase() === name.toLowerCase()) && s.shiftDate === date && (!filter || (s.position ?? "").toLowerCase() === filter.toLowerCase()));

  const people = useMemo(() => {
    let list = d.people;
    if (onlyMe) list = list.filter((p) => p.name.toLowerCase() === d.myName.toLowerCase());
    if (filter) list = list.filter((p) => (p.position ?? "").toLowerCase() === filter.toLowerCase() || d.shifts.some((s) => s.employeeName?.toLowerCase() === p.name.toLowerCase() && (s.position ?? "").toLowerCase() === filter.toLowerCase()));
    if (!d.manage) list = list.filter((p) => d.shifts.some((s) => s.employeeName?.toLowerCase() === p.name.toLowerCase()) || p.name.toLowerCase() === d.myName.toLowerCase());
    return list;
  }, [d, filter, onlyMe]);

  // Shrink the printout so the whole week fits on one landscape page. Heights are rough print-size estimates in px.
  const printZoom = useMemo(() => {
    const lines = (t: string | null | undefined) => (t ? Math.ceil(t.length / 26) : 0);
    const notesH = Math.max(0, ...d.days.map((day) => d.notes.filter((x) => x.noteDate === day.date).reduce((h, x) => h + 3 + 11 * lines(x.title) + 10 * lines(x.details), 0)));
    const rowH = (name: string | null) => {
      const tallest = Math.max(0, ...d.days.map((day) => {
        const list = shiftsFor(name, day.date);
        const status = name ? (d.people.find((p) => p.name === name)?.dayStatus[day.date] ? 10 : 0) : 0;
        return status + list.reduce((h, s) => h + 14 + 10 * lines(s.notes), 0);
      }));
      return Math.max(24, tallest + 5);
    };
    const total = 60 + (d.weekNote ? 22 : 0) + 20 + notesH + 8 + (d.shifts.some((s) => !s.employeeName) ? rowH(null) : 0) + people.reduce((h, p) => h + rowH(p.name), 0) + 18;
    return Math.min(1, Math.max(0.4, 700 / total)).toFixed(3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, people, filter]);

  const myShifts = d.shifts.filter((s) => s.employeeName?.toLowerCase() === d.myName.toLowerCase());
  const openShifts = d.shifts.filter((s) => !s.employeeName);
  const target = d.laborTargetPct;
  const pctTone = (p: number | null) => (p === null || target === null ? "" : p > target + 2 ? "bad" : p > target ? "warn" : "ok");

  const newShift = (employeeName: string, shiftDate: string, positionHint: string | null) => {
    const p = d.presets[0];
    setShift({ id: null, employeeName, shiftDate, position: positionHint ?? "", startTime: p?.start ?? "10:00", endTime: p?.end ?? "18:00", breakMinutes: String(p?.breakMinutes ?? 0), notes: "" });
  };
  const editShift = (s: BoardShift) =>
    setShift({ id: s.id, employeeName: s.employeeName ?? "", position: s.position ?? "", shiftDate: s.shiftDate, startTime: s.startTime, endTime: s.endTime, breakMinutes: String(s.breakMinutes), notes: s.notes ?? "" });

  const onDrop = (e: DragEvent, name: string | null, date: string) => {
    e.preventDefault();
    setDragOver(null);
    const id = e.dataTransfer.getData("text/shift");
    if (!id) return;
    const s = d.shifts.find((x) => x.id === id);
    const copy = e.altKey || e.ctrlKey || e.metaKey;
    if (s && !copy && s.shiftDate === date && (s.employeeName ?? null)?.toLowerCase() === name?.toLowerCase()) return;
    act(() => moveShiftAction(d.locationId, id, name, date, copy));
  };

  const cell = (name: string | null, date: string, positionHint: string | null, status?: BoardData["people"][number]["dayStatus"][string]) => {
    const key = `${name ?? "~open"}|${date}`;
    const list = shiftsFor(name, date);
    const day = d.days.find((x) => x.date === date)!;
    return (
      <td
        key={date}
        className={`bcell${day.isToday ? " today" : ""}${status ? ` st-${status.kind}` : ""}${dragOver === key ? " drop" : ""}`}
        onDragOver={d.manage ? (e) => { e.preventDefault(); setDragOver(key); } : undefined}
        onDragLeave={d.manage ? () => setDragOver((k) => (k === key ? null : k)) : undefined}
        onDrop={d.manage ? (e) => onDrop(e, name, date) : undefined}
      >
        {status && <div className={`bstatus ${status.kind}`}>{status.text}</div>}
        {list.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`chip${s.warnings.some((w) => w.tone === "bad") ? " chip-bad" : s.warnings.length ? " chip-warn" : ""}${s.employeeName?.toLowerCase() === d.myName.toLowerCase() ? " mine" : ""}`}
            style={{ ["--c" as string]: s.color }}
            draggable={d.manage}
            onDragStart={(e) => { e.dataTransfer.setData("text/shift", s.id); e.dataTransfer.effectAllowed = "copyMove"; }}
            onClick={() => (d.manage ? editShift(s) : setShift(null))}
            title={[`${shortRange(s.startTime, s.endTime)} · ${hrs(s.hours)} h${s.breakMinutes > 0 ? ` (after ${s.breakMinutes} min break)` : ""}`, s.position, s.notes, ...s.warnings.map((w) => `⚠ ${w.text}`)].filter(Boolean).join("\n")}
            aria-label={`${s.employeeName ?? "Open shift"} ${shortRange(s.startTime, s.endTime)}${s.position ? `, ${s.position}` : ""}`}
          >
            <span className="chip-time">{shortRange(s.startTime, s.endTime)}</span>
            {(s.position || s.breakMinutes > 0) && <span className="chip-pos">{[s.position, s.breakMinutes > 0 ? `${s.breakMinutes}m break` : null].filter(Boolean).join(" · ")}</span>}
            {s.auto && <span className="chip-auto no-print">auto-filled</span>}
            {s.notes && <span className="chip-note">💬 {s.notes}</span>}
            {s.warnings.map((w, i) => <span key={i} className={`chip-flag ${w.tone}`}>⚠ {w.text}</span>)}
            {s.swapPending && <span className="chip-flag warn">⇄ {s.swapPending}</span>}
            {!d.manage && !s.employeeName && d.canRequest && (
              <span
                role="button"
                tabIndex={0}
                className="chip-pick"
                onClick={(e) => { e.stopPropagation(); act(() => pickUpShiftAction(d.locationId, s.id, d.myName)); }}
                onKeyDown={(e) => { if (e.key === "Enter") act(() => pickUpShiftAction(d.locationId, s.id, d.myName)); }}
              >
                Pick up
              </span>
            )}
          </button>
        ))}
        {d.manage && (
          <button type="button" className="badd no-print" onClick={() => newShift(name ?? "", date, positionHint)} aria-label={`Add shift for ${name ?? "open shift"} on ${day.dow} ${day.label}`}>
            +
          </button>
        )}
      </td>
    );
  };

  return (
    <div className="stack week-board" style={{ ["--print-zoom" as string]: printZoom }}>
      <div className="spread">
        <div>
          <h1>Schedule</h1>
          <p className="muted">
            Week of {d.days[0].dow} {d.days[0].label} – {d.days[6].dow} {d.days[6].label}{" "}
            {d.published ? (
              d.changedSincePublish ? <span className="pill warn">Changed since posted</span> : <span className="pill ok">Posted</span>
            ) : (
              <span className="pill">Draft · only managers see it</span>
            )}
          </p>
        </div>
        <div className="row no-print">
          <Link className="btn small secondary" href={`?week=${d.prevWeek}`} aria-label="Previous week">‹ Prev</Link>
          {d.weekStart !== d.thisWeek && <Link className="btn small secondary" href="?">This week</Link>}
          <Link className="btn small secondary" href={`?week=${d.nextWeek}`} aria-label="Next week">Next ›</Link>
          <input
            type="date"
            aria-label="Jump to week"
            style={{ width: 150, minHeight: 34 }}
            onChange={(e) => { if (e.target.value) router.push(`?week=${e.target.value}`); }}
          />
        </div>
      </div>

      {d.manage && (
        <div className="row no-print">
          {(!d.published || d.changedSincePublish) && (
            <button type="button" className="btn small" disabled={pending} onClick={() => act(() => publishWeekAction(d.locationId, d.weekStart, true))}>
              {d.published ? "Repost changes" : "Post schedule"}
            </button>
          )}
          {d.published && <button type="button" className="btn small secondary" disabled={pending} onClick={() => act(() => publishWeekAction(d.locationId, d.weekStart, false))}>Take down</button>}
          {d.autoFill && <button type="button" className={`btn small${d.shifts.length ? " secondary" : ""}`} disabled={pending} onClick={() => setFilling(true)}>Auto-fill</button>}
          {autoCount > 0 && !d.published && <button type="button" className="btn small secondary" disabled={pending} onClick={() => act(() => undoAutoFillAction(d.locationId, d.weekStart), () => setDraft(null))} title="Removes the shifts auto-fill added. Shifts you entered or changed stay.">Undo auto-fill ({autoCount})</button>}
          {d.shifts.length === 0 && <button type="button" className="btn small secondary" disabled={pending} onClick={() => act(() => copyWeekAction(d.locationId, d.weekStart))}>Copy last week</button>}
          <button type="button" className="btn small secondary" onClick={() => newShift("", d.days[0].date, null)}>+ Open shift</button>
          <button type="button" className="btn small secondary" onClick={() => setNote({ id: null, noteDate: d.days.find((x) => x.isToday)?.date ?? d.days[0].date, kind: "note", title: "", details: "", atTime: "", headcount: "" })}>+ Day note</button>
          {!editingWeekNote && <button type="button" className="btn small secondary" onClick={() => setEditingWeekNote(true)}>{d.weekNote ? "Edit week note" : "+ Week note"}</button>}
          <button type="button" className="btn small secondary" onClick={() => window.print()}>Print</button>
          {d.shifts.length > 0 && (confirmClear ? (
            <span className="row" style={{ gap: 6 }}>
              <span className="small">Remove all {d.shifts.length} shifts this week?</span>
              <button type="button" className="btn small danger" disabled={pending} onClick={() => act(() => clearWeekAction(d.locationId, d.weekStart), () => setConfirmClear(false))}>Yes, clear</button>
              <button type="button" className="btn small secondary" onClick={() => setConfirmClear(false)}>No</button>
            </span>
          ) : (
            <button type="button" className="btn small danger" onClick={() => setConfirmClear(true)}>Clear week</button>
          ))}
        </div>
      )}

      {toast && <p className={`notice ${toast.ok ? "ok" : "bad"} no-print`} role="status">{toast.message}</p>}
      {draft && draft.week === d.weekStart && <AutoFillSummary report={draft.report} data={d} onClose={() => setDraft(null)} />}

      {editingWeekNote ? (
        <div className="card stack no-print" style={{ gap: 8 }}>
          <label className="field">Note for the whole week (everyone sees it)
            <textarea rows={2} value={weekNote} onChange={(e) => setWeekNote(e.target.value)} maxLength={500} placeholder="Inventory Sunday night, all hands. New menu starts Wednesday." />
          </label>
          <div className="row">
            <button type="button" className="btn small" disabled={pending} onClick={() => act(() => saveWeekNoteAction(d.locationId, d.weekStart, weekNote), () => setEditingWeekNote(false))}>Save note</button>
            <button type="button" className="btn small secondary" onClick={() => setEditingWeekNote(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        d.weekNote && <div className="notice info">📌 {d.weekNote}</div>
      )}

      {d.askedToCover > 0 && (
        <p className="notice warn no-print">
          {d.askedToCover === 1 ? "A teammate asked you to take a shift." : `${d.askedToCover} teammates asked you to take a shift.`} <Link href={`/l/${d.locationId}/schedule/requests`}>Answer</Link>
        </p>
      )}

      {!d.visible ? (
        <div className="card muted">This week&apos;s schedule isn&apos;t posted yet. Check back once your manager posts it.</div>
      ) : (
        <>
          {!d.manage && (
            <div className="card stack no-print" style={{ gap: 8 }}>
              <strong>My shifts this week</strong>
              {myShifts.length === 0 ? <span className="muted">You&apos;re not on the schedule this week.</span> : (
                <div className="myweek">
                  {myShifts.map((s) => {
                    const day = d.days.find((x) => x.date === s.shiftDate)!;
                    return (
                      <div key={s.id} className="myshift" style={{ ["--c" as string]: s.color }}>
                        <b>{day.dow} {day.label}</b>
                        <span>{shortRange(s.startTime, s.endTime)} · {hrs(s.hours)} h</span>
                        {s.position && <span className="muted small">{s.position}</span>}
                        {s.notes && <span className="small">💬 {s.notes}</span>}
                        {s.swapPending ? <span className="chip-flag warn">⇄ {s.swapPending}</span> : d.canRequest && s.upcoming && <Link className="btn small secondary myshift-swap" href={`/l/${d.locationId}/schedule/requests?swap=${s.id}`} aria-label={`Swap ${day.dow} ${day.label} shift`}>⇄ Swap</Link>}
                      </div>
                    );
                  })}
                </div>
              )}
              {openShifts.length > 0 && d.canRequest && <span className="small muted">{openShifts.length} open shift{openShifts.length === 1 ? "" : "s"} below. Tap Pick up to ask for one.</span>}
            </div>
          )}

          <div className="cards sched-stats">
            <div className="card stat"><div className="label">Scheduled hours</div><div className="value">{hrs(d.totals.hours)}</div><div className="note">{d.shifts.length - d.totals.openShifts} shifts{d.totals.openShifts ? ` · ${d.totals.openShifts} open` : ""}</div></div>
            {d.showPay && <div className="card stat"><div className="label">Labor cost</div><div className="value">{money(d.totals.cost)}</div><div className="note">{d.overtimeRate === 1 ? "wages, overtime at the regular rate" : `wages incl. overtime at ${d.overtimeRate}x`}{d.payrollTaxPercent > 0 && `, plus ${d.payrollTaxPercent}% payroll tax`}{d.people.some((p) => p.salaried) && ", salaries included"}</div></div>}
            {d.totals.sales !== null && <div className="card stat"><div className="label">Sales</div><div className="value">{money(d.totals.sales)}</div><div className="note">actual, or forecast from past weeks</div></div>}
            {d.showPay && d.totals.laborPct !== null && (
              <div className="card stat"><div className="label">Labor %</div><div className={`value tone-${pctTone(d.totals.laborPct)}`}>{d.totals.laborPct.toFixed(1)}%</div><div className="note">{target !== null ? `target ${target}%` : "set a target in Setup"}</div></div>
            )}
            {d.manage && <div className="card stat"><div className="label">Warnings</div><div className={`value${d.totals.warnings ? " tone-warn" : ""}`}>{d.totals.warnings}</div><div className="note">time off, availability, overlaps, overtime</div></div>}
          </div>

          <div className="row no-print" style={{ gap: 6 }}>
            <button type="button" className={`fchip${!filter ? " on" : ""}`} onClick={() => setFilter("")}>All positions</button>
            {d.positions.map((p) => (
              <button key={p.name} type="button" className={`fchip${filter === p.name ? " on" : ""}`} style={{ ["--c" as string]: p.color }} onClick={() => setFilter(filter === p.name ? "" : p.name)}>
                <i /> {p.name}
              </button>
            ))}
            {!d.manage && <label className="check small"><input type="checkbox" checked={onlyMe} onChange={(e) => setOnlyMe(e.target.checked)} /> Only me</label>}
            {d.manage && <span className="small muted">Click a shift to edit. Drag to move it, hold Alt (Option) while dropping to copy.</span>}
          </div>

          <div className="tablewrap board-wrap">
            <table className="board">
              <thead>
                <tr>
                  <th className="bname">Team</th>
                  {d.days.map((day) => (
                    <th key={day.date} className={day.isToday ? "today" : undefined}>
                      <Link href={`/l/${d.locationId}/schedule/day?date=${day.date}`} className="bday">
                        <span>{day.dow}</span> <b>{day.label}</b>
                      </Link>
                    </th>
                  ))}
                  <th className="bweek">Week</th>
                </tr>
                <tr className="notes-row">
                  <th className="bname small muted">Day notes</th>
                  {d.days.map((day) => {
                    const list = d.notes.filter((x) => x.noteDate === day.date);
                    return (
                      <th key={day.date} className={day.isToday ? "today" : undefined}>
                        {day.closed && <div className="small muted">{day.closed.startsWith("Closed") ? day.closed : `Closed: ${day.closed}`}</div>}
                        {list.map((x) => {
                          const meta = DAY_NOTE_LABEL[x.kind] ?? DAY_NOTE_LABEL.note;
                          return (
                            <button
                              key={x.id}
                              type="button"
                              className={`dnote ${meta.tone}`}
                              onClick={() => (d.manage ? setNote({ id: x.id, noteDate: x.noteDate, kind: x.kind, title: x.title, details: x.details ?? "", atTime: x.atTime ?? "", headcount: x.headcount?.toString() ?? "" }) : setViewNote(x))}
                              title={[meta.label, x.atTime && shortRange(x.atTime, x.atTime).split("–")[0], x.details].filter(Boolean).join(" · ")}
                            >
                              <span aria-hidden>{meta.icon}</span> {x.title}
                              {x.atTime && <span className="muted"> · {shortRange(x.atTime, x.atTime).split("–")[0]}</span>}
                              {x.headcount !== null && <span className="muted"> · {x.headcount}</span>}
                              {x.details && <span className="dnote-details">{x.details}</span>}
                            </button>
                          );
                        })}
                        {d.manage && (
                          <button type="button" className="dnote-add no-print" onClick={() => setNote({ id: null, noteDate: day.date, kind: "note", title: "", details: "", atTime: "", headcount: "" })} aria-label={`Add note for ${day.dow} ${day.label}`}>
                            + note
                          </button>
                        )}
                      </th>
                    );
                  })}
                  <th />
                </tr>
              </thead>
              <tbody>
                {(d.manage || openShifts.length > 0) && (
                  <tr className={`open-row${openShifts.length === 0 ? " no-print" : ""}`}>
                    <td className="bname"><strong>Open shifts</strong><div className="small muted">anyone can pick up</div></td>
                    {d.days.map((day) => cell(null, day.date, null))}
                    <td className="num">{hrs(openShifts.reduce((t, s) => t + s.hours, 0))}</td>
                  </tr>
                )}
                {people.map((p) => {
                  const over = p.maxHours !== null && p.hours > p.maxHours;
                  const under = p.minHours !== null && p.hours < p.minHours && p.hours > 0;
                  return (
                    <tr key={p.name} className={p.name.toLowerCase() === d.myName.toLowerCase() ? "me" : undefined}>
                      <td className="bname">
                        <span className="pdot" style={{ background: p.color }} aria-hidden />
                        <strong>{p.name}</strong>
                        <div className="small muted">{p.position ?? (p.onRoster ? "" : "not on roster")}</div>
                      </td>
                      {d.days.map((day) => cell(p.name, day.date, p.position, p.dayStatus[day.date]))}
                      <td className="bweek">
                        <b className={over ? "tone-bad" : under ? "tone-warn" : undefined}>{hrs(p.hours)} h</b>
                        {(p.minHours !== null || p.maxHours !== null) && <div className="small muted no-print" title="Hours they want">want {p.minHours ?? 0}–{p.maxHours ?? "∞"}</div>}
                        {p.warnings.map((w, i) => <div key={i} className={`small no-print tone-${w.tone}`}>⚠ {w.text}</div>)}
                        {d.showPay && p.cost !== null && p.cost > 0 && <div className="small muted no-print">{money(p.cost)}{p.salaried && " salary"}</div>}
                        {d.showPay && p.cost === null && p.hours > 0 && <div className="small tone-warn no-print" title="Set a pay rate on Employees">no rate</div>}
                      </td>
                    </tr>
                  );
                })}
                {people.length === 0 && (
                  <tr>
                    <td colSpan={9} className="muted">
                      {d.manage ? <>No one on the roster yet. <Link href={`/l/${d.locationId}/schedule/employees`}>Add employees</Link> to start building the schedule.</> : "No shifts to show."}
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr>
                  <th className="bname">Hours</th>
                  {d.days.map((day) => <td key={day.date} className="num">{hrs(day.hours)}</td>)}
                  <td className="num"><b>{hrs(d.totals.hours)}</b></td>
                </tr>
                {d.showPay && (
                  <tr className="no-print">
                    <th className="bname">Labor $</th>
                    {d.days.map((day) => <td key={day.date} className="num" title={day.costMissing ? `${day.costMissing} shift(s) with no pay rate` : undefined}>{money(day.cost)}{day.costMissing ? "*" : ""}</td>)}
                    <td className="num"><b>{money(d.totals.cost)}</b></td>
                  </tr>
                )}
                {(d.totals.sales !== null || (d.manage && d.showPay)) && (
                  <tr className="no-print">
                    <th className="bname">
                      Sales
                      {d.manage && <div className="small muted" style={{ fontWeight: 400 }}>click to edit</div>}
                    </th>
                    {d.days.map((day) => {
                      const text = day.sales === null ? "—" : `${day.salesIsForecast && !day.salesIsSet ? "~" : ""}${money(day.sales)}`;
                      const actual = !day.salesIsForecast && !day.salesIsSet && day.sales !== null;
                      if (!d.manage || actual) return <td key={day.date} className={`num${day.salesIsForecast && !day.salesIsSet ? " muted" : ""}`} title={actual ? "Actual sales" : undefined}>{text}</td>;
                      if (salesEdit?.date === day.date) {
                        const save = (value: string | null) => act(() => setSalesEstimateAction(d.locationId, day.date, value), () => setSalesEdit(null));
                        return (
                          <td key={day.date} className="num sales-edit">
                            <input
                              autoFocus
                              inputMode="decimal"
                              aria-label={`Estimated sales for ${day.dow} ${day.label}`}
                              value={salesEdit.value}
                              onChange={(e) => setSalesEdit({ date: day.date, value: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") save(salesEdit.value.trim() === "" ? null : salesEdit.value);
                                if (e.key === "Escape") setSalesEdit(null);
                              }}
                            />
                            <span className="row" style={{ gap: 4, justifyContent: "flex-end" }}>
                              <button type="button" className="btn small" disabled={pending} onClick={() => save(salesEdit.value.trim() === "" ? null : salesEdit.value)}>Save</button>
                              {day.salesIsSet && <button type="button" className="btn small secondary" disabled={pending} onClick={() => save(null)} title={day.salesComputed !== null ? `Forecast says ${money(day.salesComputed)}` : undefined}>Use forecast</button>}
                              <button type="button" className="btn small secondary" onClick={() => setSalesEdit(null)}>Cancel</button>
                            </span>
                          </td>
                        );
                      }
                      return (
                        <td key={day.date} className={`num${day.salesIsSet ? "" : " muted"}`}>
                          <button
                            type="button"
                            className={`sales-btn${day.salesIsSet ? " set" : ""}`}
                            onClick={() => setSalesEdit({ date: day.date, value: day.sales === null ? "" : String(day.sales) })}
                            title={day.salesIsSet ? `Your estimate${day.salesComputed !== null ? `. Forecast from past weeks: ${money(day.salesComputed)}` : ""}. Click to change.` : day.closed ? "Closed this day. If you're opening, click to set your own estimate." : "Forecast from past weeks. Click to set your own estimate."}
                          >
                            {text}{day.salesIsSet && <span aria-label="set by you"> ✎</span>}
                          </button>
                        </td>
                      );
                    })}
                    <td className="num"><b>{money(d.totals.sales)}</b></td>
                  </tr>
                )}
                {d.showPay && d.totals.sales !== null && (
                  <tr className="no-print">
                    <th className="bname">Labor %</th>
                    {d.days.map((day) => <td key={day.date} className={`num tone-${pctTone(day.laborPct)}`}>{day.laborPct === null || day.hours === 0 ? "—" : `${day.laborPct.toFixed(1)}%`}</td>)}
                    <td className={`num tone-${pctTone(d.totals.laborPct)}`}><b>{d.totals.laborPct === null ? "—" : `${d.totals.laborPct.toFixed(1)}%`}</b></td>
                  </tr>
                )}
              </tfoot>
            </table>
          </div>
          {d.showPay && d.days.some((x) => x.costMissing) && <p className="small muted no-print">* Some shifts have no pay rate, so labor $ is low. Set rates on Employees.</p>}
        </>
      )}

      {filling && (
        <AutoFillModal
          data={d}
          pending={pending}
          onClose={() => setFilling(false)}
          onRun={autoFill}
          onTakeDown={() => act(() => publishWeekAction(d.locationId, d.weekStart, false))}
        />
      )}
      {shift && (
        <ShiftModal
          draft={shift}
          data={d}
          pending={pending}
          onClose={() => setShift(null)}
          onSave={(v) => act(() => saveShiftAction(d.locationId, v.id, v), () => setShift(null))}
          onDelete={(id) => act(() => deleteShiftAction(d.locationId, id), () => setShift(null))}
        />
      )}
      {note && (
        <NoteModal
          draft={note}
          days={d.days}
          pending={pending}
          onClose={() => setNote(null)}
          onSave={(v) => act(() => saveDayNoteAction(d.locationId, v.id, v), () => setNote(null))}
          onDelete={(id) => act(() => deleteDayNoteAction(d.locationId, id), () => setNote(null))}
        />
      )}
      {viewNote && (
        <Modal title={`${DAY_NOTE_LABEL[viewNote.kind]?.icon ?? ""} ${viewNote.title}`} onClose={() => setViewNote(null)}>
          <p className="muted small">{DAY_NOTE_LABEL[viewNote.kind]?.label} · {viewNote.noteDate}{viewNote.atTime ? ` · ${shortRange(viewNote.atTime, viewNote.atTime).split("–")[0]}` : ""}{viewNote.headcount !== null ? ` · ${viewNote.headcount} people` : ""}</p>
          {viewNote.details && <p style={{ whiteSpace: "pre-wrap" }}>{viewNote.details}</p>}
        </Modal>
      )}
    </div>
  );
}

function ShiftModal({ draft, data, pending, onClose, onSave, onDelete }: { draft: ShiftDraft; data: BoardData; pending: boolean; onClose: () => void; onSave: (v: ShiftDraft) => void; onDelete: (id: string) => void }) {
  const [v, setV] = useState(draft);
  const [asking, setAsking] = useState(false);
  const set = (k: keyof ShiftDraft) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const existing = draft.id ? data.shifts.find((s) => s.id === draft.id) : undefined;
  const person = data.people.find((p) => p.name.toLowerCase() === v.employeeName.trim().toLowerCase());
  const status = person?.dayStatus[v.shiftDate];
  return (
    <Modal title={draft.id ? "Edit shift" : v.employeeName ? `New shift for ${v.employeeName}` : "New open shift"} onClose={onClose}>
      <form className="stack" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); onSave(v); }}>
        {data.presets.length > 0 && (
          <div className="row" style={{ gap: 6 }}>
            <span className="small muted">Quick:</span>
            {data.presets.map((p) => (
              <button
                key={p.label}
                type="button"
                className="btn small secondary"
                onClick={() => setV({ ...v, startTime: p.start, endTime: p.end, breakMinutes: String(p.breakMinutes), position: p.position ?? v.position })}
              >
                {p.label} <span className="muted">{shortRange(p.start, p.end)}</span>
              </button>
            ))}
          </div>
        )}
        <div className="grid2">
          <label className="field">Employee
            <input list="board-names" value={v.employeeName} onChange={set("employeeName")} placeholder="Blank = open shift" autoComplete="off" />
          </label>
          <datalist id="board-names">{data.rosterNames.map((n) => <option key={n} value={n} />)}</datalist>
          <label className="field">Day
            <select value={v.shiftDate} onChange={set("shiftDate")}>
              {data.days.map((x) => <option key={x.date} value={x.date}>{x.dow} {x.label}</option>)}
            </select>
          </label>
          <label className="field">Start<input type="time" value={v.startTime} onChange={set("startTime")} required /></label>
          <label className="field">End<input type="time" value={v.endTime} onChange={set("endTime")} required /></label>
          <label className="field">Break (min)<input inputMode="numeric" value={v.breakMinutes} onChange={set("breakMinutes")} /></label>
          <label className="field">Position
            <select value={v.position} onChange={set("position")}>
              <option value="">—</option>
              {data.positions.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
              {v.position && !data.positions.some((p) => p.name === v.position) && <option value={v.position}>{v.position}</option>}
            </select>
          </label>
        </div>
        <label className="field">Shift note <span className="muted small">(shows on the shift for everyone)</span>
          <input value={v.notes} onChange={set("notes")} maxLength={300} placeholder="Training on register, cover catering at 11, close drive-thru…" />
        </label>
        {status && <p className={`notice ${status.kind === "off" || status.kind === "unavailable" ? "bad" : "warn"}`}>{v.employeeName}: {status.text} that day.</p>}
        {existing && existing.warnings.length > 0 && (
          <div className="notice warn">
            {existing.warnings.map((w, i) => <div key={i}>⚠ {w.text}</div>)}
          </div>
        )}
        <div className="spread">
          <div className="row">
            <button className="btn" disabled={pending}>{pending ? "Saving…" : draft.id ? "Save shift" : "Add shift"}</button>
            <button type="button" className="btn secondary" onClick={onClose}>Cancel</button>
          </div>
          {draft.id && (asking ? (
            <span className="row" style={{ gap: 6 }}>
              <span className="small">Remove this shift?</span>
              <button type="button" className="btn small danger" disabled={pending} onClick={() => onDelete(draft.id!)}>Yes</button>
              <button type="button" className="btn small secondary" onClick={() => setAsking(false)}>No</button>
            </span>
          ) : (
            <button type="button" className="btn small danger" onClick={() => setAsking(true)}>Remove</button>
          ))}
        </div>
      </form>
    </Modal>
  );
}

function NoteModal({ draft, days, pending, onClose, onSave, onDelete }: { draft: NoteDraft; days: BoardData["days"]; pending: boolean; onClose: () => void; onSave: (v: NoteDraft) => void; onDelete: (id: string) => void }) {
  const [v, setV] = useState(draft);
  const [asking, setAsking] = useState(false);
  const set = (k: keyof NoteDraft) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <Modal title={draft.id ? "Edit day note" : "Add a note to a day"} onClose={onClose}>
      <form className="stack" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); onSave(v); }}>
        <div className="kind-pick" role="radiogroup" aria-label="Kind">
          {Object.entries(DAY_NOTE_LABEL).map(([k, m]) => (
            <button key={k} type="button" role="radio" aria-checked={v.kind === k} className={`kind ${v.kind === k ? "on" : ""}`} onClick={() => setV({ ...v, kind: k })}>
              <span aria-hidden>{m.icon}</span> {m.label}
            </button>
          ))}
        </div>
        {v.kind === "blackout" && <p className="small muted">Team members can&apos;t ask for time off on this day.</p>}
        <div className="grid2">
          <label className="field">Day
            <select value={v.noteDate} onChange={set("noteDate")}>
              {days.map((x) => <option key={x.date} value={x.date}>{x.dow} {x.label}</option>)}
              {!days.some((x) => x.date === v.noteDate) && <option value={v.noteDate}>{v.noteDate}</option>}
            </select>
          </label>
          <label className="field">Time <span className="muted small">(optional)</span><input type="time" value={v.atTime} onChange={set("atTime")} /></label>
          {(v.kind === "catering" || v.kind === "event") && (
            <label className="field">{v.kind === "catering" ? "Head count / boxes" : "Expected guests"}<input inputMode="numeric" value={v.headcount} onChange={set("headcount")} /></label>
          )}
        </div>
        <label className="field">Title<input value={v.title} onChange={set("title")} required maxLength={120} placeholder={v.kind === "catering" ? "Office lunch, 40 boxed lunches" : v.kind === "alert" ? "Health inspection window" : "What's happening"} /></label>
        <label className="field">Details<textarea rows={3} value={v.details} onChange={set("details")} maxLength={1000} placeholder="Pickup or delivery, who's on it, what to prep…" /></label>
        <div className="spread">
          <div className="row">
            <button className="btn" disabled={pending}>{pending ? "Saving…" : draft.id ? "Save note" : "Add note"}</button>
            <button type="button" className="btn secondary" onClick={onClose}>Cancel</button>
          </div>
          {draft.id && (asking ? (
            <span className="row" style={{ gap: 6 }}>
              <span className="small">Remove this note?</span>
              <button type="button" className="btn small danger" disabled={pending} onClick={() => onDelete(draft.id!)}>Yes</button>
              <button type="button" className="btn small secondary" onClick={() => setAsking(false)}>No</button>
            </span>
          ) : (
            <button type="button" className="btn small danger" onClick={() => setAsking(true)}>Remove</button>
          ))}
        </div>
      </form>
    </Modal>
  );
}
