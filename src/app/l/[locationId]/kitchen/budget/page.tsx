import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@/server/access";
import { listBudgetItems, locationToday, nonFoodSpendYtd } from "@/server/services/ops";
import { requireLocationCtx } from "@/server/session";
import { shortDate, usd } from "@/lib/format";
import { budgetSummary } from "@/domain/ops";
import { D, sum } from "@/domain/money";
import { addDays } from "@/domain/sales/sales";
import { deleteBudgetItemAction, saveBudgetItemAction } from "../actions";
import { BUDGET_CATEGORY_LABEL, BUDGET_STATUS_LABEL } from "../labels";
import { ActionButton, Editable } from "../ui";
import { BudgetForm } from "./BudgetForm";

export const metadata: Metadata = { title: "Budget and upcoming expenses" };

const PRIORITY_TONE: Record<string, string> = { urgent: "bad", soon: "warn", later: "" };

export default async function Budget({ params }: PageProps<"/l/[locationId]/kitchen/budget">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, "reports:read");
  const { today } = await locationToday(db, ctx);
  const manage = can(ctx.role, "ops:manage");
  const [items, invoiceSpend] = await Promise.all([listBudgetItems(db, ctx), nonFoodSpendYtd(db, ctx, today)]);
  const s = budgetSummary(items, today, addDays(today, 90));
  const open = items.filter((i) => i.status === "planned" || i.status === "approved");
  const closed = items.filter((i) => i.status === "purchased" || i.status === "cancelled");
  const equipmentYtd = sum(invoiceSpend.filter((r) => r.category === "equipment").map((r) => D(r.amount)));
  const otherYtd = sum(invoiceSpend.filter((r) => r.category === "other").map((r) => D(r.amount)));
  const base = `/l/${locationId}`;

  return (
    <div className="stack">
      <p className="small"><Link href={`${base}/kitchen`}>← Kitchen</Link></p>
      <h1>Budget and upcoming expenses</h1>
      <p className="muted">Repairs, replacements, upgrades and remodels you know are coming, so they get planned before they get expensive.</p>

      <div className="cards">
        <div className="card stat"><div className="label">Open items</div><div className="value">{usd(s.openTotal.toFixed(2), 0)}</div><div className="note">{s.openCount} items{s.unestimatedCount ? `, ${s.unestimatedCount} without an estimate` : ""}</div></div>
        <div className="card stat"><div className="label">Due in the next 90 days</div><div className="value">{usd(s.next90Total.toFixed(2), 0)}</div><div className="note">{s.overdueCount ? `${s.overdueCount} past their date` : "including anything overdue"}</div></div>
        <div className="card stat"><div className="label">Urgent</div><div className="value">{usd(s.urgentTotal.toFixed(2), 0)}</div></div>
        <div className="card stat"><div className="label">Bought this year</div><div className="value">{usd(s.spentYtd.toFixed(2), 0)}</div><div className="note">budget items marked purchased</div></div>
      </div>

      {manage && (
        <>
          <h2>Add an item</h2>
          <BudgetForm action={saveBudgetItemAction.bind(null, locationId, null)} />
        </>
      )}

      <h2>Coming up ({open.length})</h2>
      {open.length === 0 ? <div className="card muted">Nothing planned yet.</div> : (
        <div className="card stack">
          {open.map((i) => {
            const overdue = i.targetDate !== null && i.targetDate < today;
            const summary = (
              <div>
                <strong>{i.title}</strong> <span className={`pill ${PRIORITY_TONE[i.priority]}`} style={{ textTransform: "capitalize" }}>{i.priority}</span>{" "}
                {i.status === "approved" && <span className="pill ok">Approved</span>}
                <div className="small muted">
                  {BUDGET_CATEGORY_LABEL[i.category]} · {i.estimatedCost ? usd(i.estimatedCost) : "no estimate"}
                  {i.targetDate && <> · <span style={overdue ? { color: "var(--bad)", fontWeight: 700 } : undefined}>needed by {shortDate(i.targetDate)}{overdue ? " (past due)" : ""}</span></>}
                  {i.vendor && <> · {i.vendor}</>}
                </div>
                {i.notes && <div className="small">{i.notes}</div>}
              </div>
            );
            return manage ? (
              <Editable key={i.id} summary={summary}>
                <BudgetForm action={saveBudgetItemAction.bind(null, locationId, i.id)} initial={i} />
                <div><ActionButton run={deleteBudgetItemAction.bind(null, locationId, i.id)} label="Delete item" confirm="Delete this item?" tone="danger" /></div>
              </Editable>
            ) : <div key={i.id}>{summary}</div>;
          })}
        </div>
      )}

      <h2>Bought or cancelled</h2>
      {closed.length === 0 ? <div className="card muted">Nothing yet. Mark an item purchased with its actual cost when it&apos;s done.</div> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Item</th><th>Type</th><th>Status</th><th>Date</th><th className="num">Estimate</th><th className="num">Actual</th>{manage && <th></th>}</tr></thead>
            <tbody>
              {closed.map((i) => (
                <tr key={i.id}>
                  <td>{i.title}{i.vendor && <div className="small muted">{i.vendor}</div>}</td>
                  <td>{BUDGET_CATEGORY_LABEL[i.category]}</td>
                  <td>{BUDGET_STATUS_LABEL[i.status]}</td>
                  <td>{shortDate(i.purchasedOn)}</td>
                  <td className="num">{usd(i.estimatedCost)}</td>
                  <td className="num">{usd(i.actualCost)}</td>
                  {manage && <td><Editable summary={null}><BudgetForm action={saveBudgetItemAction.bind(null, locationId, i.id)} initial={i} /></Editable></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>Equipment and other purchases from receipts ({today.slice(0, 4)})</h2>
      <div className="notice info">
        <strong>Where one-off purchases go:</strong> upload the receipt on <Link href={`${base}/invoices`}>Invoices</Link> like any vendor invoice. On the review screen, set the line category to
        {" "}<strong>Equipment</strong> for things like a new fryer, smallwares or tools, or <strong>Other</strong> for things like staff t-shirts and uniforms.
        Those categories stay out of food cost (unless you turn them on in Settings) and add up here. If it was planned on this page, also mark the item purchased with the actual cost.
      </div>
      <div className="cards">
        <div className="card stat"><div className="label">Equipment from receipts</div><div className="value">{usd(equipmentYtd.toFixed(2), 0)}</div><div className="note">year to date</div></div>
        <div className="card stat"><div className="label">Other (uniforms, misc.)</div><div className="value">{usd(otherYtd.toFixed(2), 0)}</div><div className="note">year to date, includes separated tax and fees</div></div>
      </div>
      {invoiceSpend.length > 0 && (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Vendor</th><th>Category</th><th className="num">Year to date</th></tr></thead>
            <tbody>{invoiceSpend.map((r) => <tr key={`${r.vendor}-${r.category}`}><td>{r.vendor ?? "Unknown vendor"}</td><td style={{ textTransform: "capitalize" }}>{r.category}</td><td className="num">{usd(r.amount)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
