import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { knownStaffNames, listRequests } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate } from "@/lib/format";
import { decideRequestAction, submitRequestAction, withdrawRequestAction } from "../actions";
import { REQUEST_KIND_LABEL } from "../labels";
import { ActionButton } from "../ui";
import { DecideButtons, RequestForm } from "./RequestForms";

export const metadata: Metadata = { title: "Employee requests" };

const STATUS_TONE: Record<string, string> = { pending: "warn", approved: "ok", denied: "bad", withdrawn: "" };

export default async function Requests({ params }: PageProps<"/l/[locationId]/kitchen/requests">) {
  const { locationId } = await params;
  const { ctx, db, user } = await requireLocationCtx(locationId, ["kitchen:requests", "ops:manage"]);
  const manage = can(ctx, "ops:manage");
  const [rows, names] = await Promise.all([listRequests(db, ctx), knownStaffNames(db, ctx)]);
  const visible = manage ? rows : rows.filter((r) => r.submittedBy === ctx.userId);
  const pending = visible.filter((r) => r.status === "pending");
  const done = visible.filter((r) => r.status !== "pending");
  const when = (r: (typeof rows)[number]) =>
    r.startDate ? `${shortDate(r.startDate)}${r.endDate && r.endDate !== r.startDate ? ` – ${shortDate(r.endDate)}` : ""}` : "—";
  const base = `/l/${locationId}/kitchen`;

  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Kitchen</Link></p>
      <h1>Employee requests</h1>
      {can(ctx, "kitchen:requests") && (
        <>
          <h2>New request</h2>
          <RequestForm action={submitRequestAction.bind(null, locationId)} names={names} defaultName={manage ? "" : user.name} />
        </>
      )}

      <h2>Waiting for an answer ({pending.length})</h2>
      {pending.length === 0 ? <div className="card muted">Nothing pending.</div> : (
        <div className="stack">
          {pending.map((r) => (
            <div key={r.id} className="card stack" style={{ gap: 8 }}>
              <div className="spread">
                <strong>{r.employeeName} · {REQUEST_KIND_LABEL[r.kind]}</strong>
                <span className="small muted">{when(r)} · sent {shortDate(r.createdAt.toISOString().slice(0, 10))}</span>
              </div>
              {r.details && <p>{r.details}</p>}
              <div className="row">
                {manage && <DecideButtons decide={decideRequestAction.bind(null, locationId, r.id)} />}
                {(r.submittedBy === ctx.userId || manage) && <ActionButton run={withdrawRequestAction.bind(null, locationId, r.id)} label="Withdraw" confirm="Withdraw this request?" />}
              </div>
            </div>
          ))}
        </div>
      )}

      <h2>Answered</h2>
      {done.length === 0 ? <div className="card muted">None yet.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Employee</th><th>Request</th><th>Dates</th><th>Details</th><th>Status</th><th>Manager note</th></tr></thead>
            <tbody>
              {done.map((r) => (
                <tr key={r.id}>
                  <td>{r.employeeName}</td>
                  <td>{REQUEST_KIND_LABEL[r.kind]}</td>
                  <td>{when(r)}</td>
                  <td className="small">{r.details ?? ""}</td>
                  <td><span className={`pill ${STATUS_TONE[r.status]}`} style={{ textTransform: "capitalize" }}>{r.status}</span></td>
                  <td className="small">{r.response ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!manage && <p className="small muted">You see the requests you sent. Approved time off shows on the schedule.</p>}
    </div>
  );
}
