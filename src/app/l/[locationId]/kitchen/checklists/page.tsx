import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { assignedChecklistIds, assigneesByChecklist } from "@/server/services/checklistAssignments";
import { checklistDay } from "@/server/services/kitchen";
import { locationToday } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { localDateTime } from "@/domain/calendar";
import { POSITIONS, positionLabel, SHIFTS, shiftLabel } from "@/domain/checklistTemplates";
import { clockLabel } from "@/domain/ops";
import { addTasksAction, loadStarterChecklistsAction, removeTaskAction, saveChecklistAction, setTaskDoneAction } from "../extraActions";
import { ActionButton, Editable, PrintButton } from "../ui";
import { AddTasksForm, ChecklistCard, ChecklistForm, TaskSetupList, WhoAmI } from "./ChecklistForms";
import { LiveRefresh } from "./LiveRefresh";

export const metadata: Metadata = { title: "Checklists" };

/** The shift that's on now: open before 11 AM, mid until 4 PM, then close. */
function currentShift(time: string) {
  return time < "11:00" && time >= "04:00" ? "open" : time >= "11:00" && time < "16:00" ? "mid" : "close";
}

export default async function Checklists({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/checklists">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:checklists", "ops:manage"]);
  const { today, loc } = await locationToday(db, ctx);
  const date = typeof sp.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && sp.date <= today ? sp.date : today;
  const manage = can(ctx, "ops:manage");
  const logger = can(ctx, "kitchen:checklists");
  const view = sp.view === "manager" && manage ? "manager" : sp.view === "setup" && manage ? "setup" : "do";
  const shift = typeof sp.shift === "string" && (sp.shift === "all" || SHIFTS.some((s) => s.key === sp.shift)) ? sp.shift : currentShift(localDateTime(new Date(), loc.timezone).time);
  const pos = typeof sp.pos === "string" && POSITIONS.some((p) => p.key === sp.pos) ? sp.pos : "all";
  const [everyList, allLists, assigned, assignees] = await Promise.all([
    checklistDay(db, ctx, date),
    view === "setup" ? checklistDay(db, ctx, date, true) : Promise.resolve([]),
    assignedChecklistIds(db, ctx),
    manage ? assigneesByChecklist(db, ctx) : Promise.resolve(new Map<string, string[]>()),
  ]);
  // Someone with assigned checklists sees just those. A manager can switch to all of them.
  const showAll = manage && sp.who === "all";
  const mineOnly = view === "do" && assigned !== null && !showAll;
  const lists = mineOnly ? everyList.filter((l) => assigned.has(l.list.id)) : everyList;
  const time = (d: Date) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: loc.timezone });
  const doneTime = (l: (typeof lists)[number], d: Date) => (l.list.shift === "weekly" ? `${d.toLocaleDateString("en-US", { weekday: "short", timeZone: loc.timezone })} ${time(d)}` : time(d));
  const base = `/l/${locationId}/kitchen`;
  const editable = logger && date === today;
  const href = (o: Record<string, string>) => {
    const q = new URLSearchParams({ ...(date !== today ? { date } : {}), view, shift, pos, ...(showAll ? { who: "all" } : {}), ...o });
    if (q.get("view") === "do") q.delete("view");
    if (q.get("pos") === "all") q.delete("pos");
    if (q.get("who") === "mine") q.delete("who");
    return `?${q.toString()}`;
  };
  const shown = mineOnly ? lists : lists.filter((l) => (shift === "all" || l.list.shift === shift || (!l.list.shift && shift !== "weekly")) && (pos === "all" || !l.list.position || l.list.position === pos));
  const meta = (l: (typeof lists)[number]["list"]) => [l.shift === "weekly" ? "Weekly, check-offs stay all week" : shiftLabel(l.shift), positionLabel(l.position), l.dueTime ? `due ${clockLabel(l.dueTime)}` : ""].filter(Boolean).join(" · ");
  const totalTasks = lists.reduce((t, l) => t + l.tasks.length, 0);
  const totalDone = lists.reduce((t, l) => t + l.doneCount, 0);
  const byPerson = new Map<string, number>();
  for (const l of lists) for (const t of l.tasks) if (t.done) byPerson.set(t.done.initials ?? "?", (byPerson.get(t.done.initials ?? "?") ?? 0) + 1);

  return (
    <div className="stack">
      {date === today && view !== "setup" && <LiveRefresh />}
      <p className="small no-print"><Link href={base}>← Kitchen</Link></p>
      <div className="spread">
        <div>
          <h1>Cleaning and stocking checklists</h1>
          <p className="muted">{loc.name} · {date === today ? "Today" : shortDate(date)} · {totalDone} of {totalTasks} tasks done</p>
        </div>
        <form className="row no-print" method="get">
          {view !== "do" && <input type="hidden" name="view" value={view} />}
          {showAll && <input type="hidden" name="who" value="all" />}
          <input type="date" name="date" defaultValue={date} max={today} aria-label="Date" style={{ width: "auto" }} />
          <button className="btn small secondary">Show day</button>
        </form>
      </div>

      {manage && (
        <div className="round-tabs no-print" aria-label="View">
          <Link href={href({ view: "do" })} aria-current={view === "do" ? "page" : undefined}>Checklists</Link>
          <Link href={href({ view: "manager" })} aria-current={view === "manager" ? "page" : undefined}>Manager view</Link>
          <Link href={href({ view: "setup" })} aria-current={view === "setup" ? "page" : undefined}>Set up</Link>
        </div>
      )}

      {view === "do" && manage && assigned && (
        <div className="row no-print" style={{ gap: 6 }}>
          <Link className={`btn small ${showAll ? "secondary" : ""}`} href={href({ who: "mine" })}>My checklists</Link>
          <Link className={`btn small ${showAll ? "" : "secondary"}`} href={href({ who: "all" })}>All checklists</Link>
        </div>
      )}

      {mineOnly && everyList.length > 0 && lists.length === 0 && (
        <div className="notice info">The checklists assigned to you are turned off right now. Ask a manager which one to use.</div>
      )}

      {everyList.length === 0 && view !== "setup" && (
        <div className="notice info">
          {manage ? (
            <span className="row">
              No checklists yet. Load the starter cleaning and stocking lists for every shift and position, then edit them to fit your store.
              <ActionButton run={loadStarterChecklistsAction.bind(null, locationId)} label="Load starter checklists" tone="primary" />
            </span>
          ) : "A manager needs to set up checklists first."}
        </div>
      )}

      {view === "do" && lists.length > 0 && (
        <>
          {!mineOnly && <div className="stack no-print" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 6 }}>
              <span className="small" style={{ fontWeight: 700, minWidth: 64 }}>Shift</span>
              {[{ key: "all", label: "All" }, ...SHIFTS].map((s) => (
                <Link key={s.key} className={`btn small ${shift === s.key ? "" : "secondary"}`} href={href({ shift: s.key })}>{s.label}</Link>
              ))}
            </div>
            <div className="row" style={{ gap: 6 }}>
              <span className="small" style={{ fontWeight: 700, minWidth: 64 }}>Position</span>
              {[{ key: "all", label: "All" }, ...POSITIONS].map((p) => (
                <Link key={p.key} className={`btn small ${pos === p.key ? "" : "secondary"}`} href={href({ pos: p.key })}>{p.label}</Link>
              ))}
            </div>
          </div>}
          {editable && <WhoAmI />}
          {shown.length === 0 && <div className="card muted">No checklists for this shift and position.</div>}
          <div className="cards" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", alignItems: "start" }}>
            {shown.map((l) => (
              <ChecklistCard
                key={l.list.id}
                name={l.list.name}
                meta={meta(l.list)}
                canEdit={editable}
                tasks={l.tasks.map((t) => ({ id: t.task.id, section: t.task.section, title: t.task.title, done: t.done ? { initials: t.done.initials, time: doneTime(l, t.done.doneAt) } : null }))}
                toggles={Object.fromEntries(l.tasks.map((t) => [t.task.id, setTaskDoneAction.bind(null, locationId, t.task.id)]))}
              />
            ))}
          </div>
        </>
      )}

      {view === "manager" && lists.length > 0 && (
        <>
          <div className="spread no-print">
            <p className="small muted" style={{ margin: 0 }}>Every checklist for the day. Open a row to see what&apos;s still not done.</p>
            <PrintButton />
          </div>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Checklist</th><th>Shift</th><th>Position</th><th className="num">Done</th><th>Status</th><th>Done by</th></tr></thead>
              <tbody>
                {lists.map((l) => {
                  const left = l.tasks.filter((t) => !t.done);
                  const who = [...new Set(l.tasks.flatMap((t) => (t.done?.initials ? [t.done.initials] : [])))];
                  const late = !!l.list.dueTime && date === today && left.length > 0 && localDateTime(new Date(), loc.timezone).time >= l.list.dueTime;
                  return (
                    <tr key={l.list.id} className={late ? "flag-error" : left.length && l.doneCount ? "flag-warn" : undefined}>
                      <td>
                        <strong>{l.list.name}</strong>
                        {assignees.has(l.list.id) && <div className="small muted">Assigned to {assignees.get(l.list.id)!.join(", ")}</div>}
                        {left.length > 0 && (
                          <details>
                            <summary className="small">{left.length} not done</summary>
                            <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 18 }}>{left.map((t) => <li key={t.task.id}>{t.task.title}</li>)}</ul>
                          </details>
                        )}
                      </td>
                      <td>{shiftLabel(l.list.shift)}</td>
                      <td>{positionLabel(l.list.position)}</td>
                      <td className="num">{l.doneCount}/{l.tasks.length}</td>
                      <td>
                        {l.tasks.length && !left.length ? <span className="pill ok">Complete</span> : late ? <span className="pill bad">Late</span> : l.doneCount ? <span className="pill warn">In progress</span> : <span className="pill">Not started</span>}
                      </td>
                      <td className="small">{who.join(", ") || "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {byPerson.size > 0 && (
            <div className="card">
              <strong>Tasks done by person:</strong> {[...byPerson.entries()].sort((a, b) => b[1] - a[1]).map(([p, n]) => `${p} ${n}`).join(" · ")}
            </div>
          )}
        </>
      )}

      {view === "setup" && (
        <>
          <div className="notice info row">
            Starter lists cover open, mid and close for line, prep, front, dish and manager, plus a weekly deep clean. Loading again only adds lists you don&apos;t have. To give someone their own lists, open them under Schedule, Employees or on the Team page.
            <ActionButton run={loadStarterChecklistsAction.bind(null, locationId)} label="Load starter checklists" />
          </div>
          <h2>Add a checklist</h2>
          <ChecklistForm action={saveChecklistAction.bind(null, locationId, null)} />
          {allLists.map((l) => (
            <div key={l.list.id} className="card stack">
              <Editable summary={<span><strong>{l.list.name}</strong> <span className="small muted">· {meta(l.list)}</span>{!l.list.active && <span className="pill" style={{ marginLeft: 6 }}>Inactive</span>}</span>}>
                <ChecklistForm action={saveChecklistAction.bind(null, locationId, l.list.id)} initial={l.list} />
              </Editable>
              <TaskSetupList tasks={l.tasks.map((t) => ({ id: t.task.id, section: t.task.section, title: t.task.title, remove: removeTaskAction.bind(null, locationId, t.task.id) }))} />
              <AddTasksForm action={addTasksAction.bind(null, locationId, l.list.id)} />
            </div>
          ))}
        </>
      )}
    </div>
  );
}
