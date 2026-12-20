import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { checklistDay } from "@/server/services/kitchen";
import { locationToday } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { clockLabel } from "@/domain/ops";
import { addTasksAction, removeTaskAction, saveChecklistAction, setTaskDoneAction } from "../extraActions";
import { Editable } from "../ui";
import { AddTasksForm, ChecklistCard, ChecklistForm, TaskSetupList } from "./ChecklistForms";

export const metadata: Metadata = { title: "Checklists" };

export default async function Checklists({ params, searchParams }: PageProps<"/l/[locationId]/kitchen/checklists">) {
  const { locationId } = await params;
  const sp = await searchParams;
  const { ctx, db } = await requireLocationCtx(locationId);
  const { today, loc } = await locationToday(db, ctx);
  const date = typeof sp.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && sp.date <= today ? sp.date : today;
  const manage = can(ctx.role, "ops:manage");
  const logger = can(ctx.role, "ops:log");
  const [lists, allLists] = await Promise.all([checklistDay(db, ctx, date), manage ? checklistDay(db, ctx, date, true) : Promise.resolve([])]);
  const time = (d: Date) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: loc.timezone });
  const base = `/l/${locationId}/kitchen`;
  const editable = logger && date === today;

  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Kitchen</Link></p>
      <div className="spread">
        <div>
          <h1>Checklists</h1>
          <p className="muted">{date === today ? "Today" : shortDate(date)} · opening, closing and cleaning tasks, ticked off with initials</p>
        </div>
        <form className="row" method="get">
          <input type="date" name="date" defaultValue={date} max={today} aria-label="Date" style={{ width: "auto" }} />
          <button className="btn small secondary">Show day</button>
        </form>
      </div>

      {lists.length === 0 && <div className="notice info">{manage ? "Add your first checklist below, like Opening or Closing, with one task per line." : "A manager needs to set up checklists first."}</div>}
      <div className="cards" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", alignItems: "start" }}>
        {lists.map((l) => (
          <ChecklistCard
            key={l.list.id}
            name={l.list.name}
            due={l.list.dueTime ? clockLabel(l.list.dueTime) : null}
            canEdit={editable}
            tasks={l.tasks.map((t) => ({ id: t.task.id, title: t.task.title, done: t.done ? { initials: t.done.initials, time: time(t.done.doneAt) } : null }))}
            toggles={Object.fromEntries(l.tasks.map((t) => [t.task.id, setTaskDoneAction.bind(null, locationId, t.task.id)]))}
          />
        ))}
      </div>

      {manage && (
        <>
          <h2>Set up checklists</h2>
          <ChecklistForm action={saveChecklistAction.bind(null, locationId, null)} />
          {allLists.map((l) => (
            <div key={l.list.id} className="card stack">
              <Editable summary={<strong>{l.list.name}{l.list.dueTime ? ` · due ${clockLabel(l.list.dueTime)}` : ""}{!l.list.active && <span className="pill" style={{ marginLeft: 6 }}>Inactive</span>}</strong>}>
                <ChecklistForm action={saveChecklistAction.bind(null, locationId, l.list.id)} initial={l.list} />
              </Editable>
              <TaskSetupList tasks={l.tasks.map((t) => ({ id: t.task.id, title: t.task.title, remove: removeTaskAction.bind(null, locationId, t.task.id) }))} />
              <AddTasksForm action={addTasksAction.bind(null, locationId, l.list.id)} />
            </div>
          ))}
        </>
      )}
    </div>
  );
}
