"use client";
import { useMemo, useState, useTransition } from "react";
import { SPEND_CATEGORIES, SpendCategory } from "@/domain/costEngine";
import { reconcileInvoice, ReviewIssue } from "@/domain/invoices/reconcile";
import { approveAction, saveReviewAction } from "../actions";

interface Line {
  lineNumber: number;
  sku: string | null;
  description: string | null;
  quantity: string | null;
  unit: string | null;
  packSize: string | null;
  unitPrice: string | null;
  lineTotal: string | null;
  catchWeight?: string | null;
  category: SpendCategory | null;
  confidence: string | null;
  sourceRow: { row?: number | null; page?: number | null } | null;
}

interface Props {
  locationId: string;
  editable: boolean;
  canApprove: boolean;
  invoice: {
    id: string;
    version: number;
    status: string;
    vendorId: string | null;
    vendorNameRaw: string | null;
    invoiceNumber: string | null;
    deliveryDate: string | null;
    subtotal: string | null;
    tax: string | null;
    fees: string | null;
    discount: string | null;
    total: string | null;
    isCreditMemo: boolean;
    goodsReturned: boolean | null;
  };
  lines: Line[];
  vendors: { id: string; name: string }[];
  reconciliation: { issues: ReviewIssue[]; computedSubtotal: string; computedTotal: string | null; balanced: boolean };
}

const trimNum = (v: string | null) => (v === null ? "" : v.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""));

export function ReviewEditor(props: Props) {
  const { invoice, editable } = props;
  const [pending, start] = useTransition();
  const [version, setVersion] = useState(invoice.version);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string; list?: string[] } | null>(null);
  const [vendorId, setVendorId] = useState(invoice.vendorId ?? "");
  const [newVendor, setNewVendor] = useState(invoice.vendorId ? "" : invoice.vendorNameRaw ?? "");
  const [h, setH] = useState({
    invoiceNumber: invoice.invoiceNumber ?? "",
    deliveryDate: invoice.deliveryDate ?? "",
    subtotal: trimNum(invoice.subtotal),
    tax: trimNum(invoice.tax),
    fees: trimNum(invoice.fees),
    discount: trimNum(invoice.discount),
    total: trimNum(invoice.total),
    isCreditMemo: invoice.isCreditMemo,
    goodsReturned: invoice.goodsReturned ?? false,
  });
  const [lines, setLines] = useState<Line[]>(
    props.lines.map((l) => ({ ...l, quantity: trimNum(l.quantity), unitPrice: trimNum(l.unitPrice), lineTotal: trimNum(l.lineTotal) })),
  );
  const [overrideReason, setOverrideReason] = useState("");

  const live = useMemo(() => {
    try {
      return reconcileInvoice(
        { vendorId: vendorId || (newVendor ? "new" : null), invoiceNumber: h.invoiceNumber || null, deliveryDate: h.deliveryDate || null, subtotal: h.subtotal || null, tax: h.tax || null, fees: h.fees || null, discount: h.discount || null, total: h.total || null },
        lines.map((l) => ({ lineNumber: l.lineNumber, sku: l.sku, description: l.description, quantity: l.quantity || null, unit: l.unit, unitPrice: l.unitPrice || null, lineTotal: l.lineTotal || null, catchWeight: l.catchWeight ?? null, confidence: l.confidence === null ? undefined : Number(l.confidence) })),
      );
    } catch {
      return null;
    }
  }, [vendorId, newVendor, h, lines]);

  const issuesFor = (n: number) => live?.issues.filter((i) => i.lineNumber === n) ?? [];
  const headerIssues = live?.issues.filter((i) => i.lineNumber === undefined) ?? [];
  const uncategorized = lines.filter((l) => !l.category).length;

  function setLine(i: number, patch: Partial<Line>) {
    setLines((prev) => prev.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  function payload() {
    return {
      expectedVersion: version,
      vendorId: vendorId || null,
      newVendorName: vendorId ? null : newVendor || null,
      invoiceNumber: h.invoiceNumber || null,
      deliveryDate: h.deliveryDate || null,
      subtotal: h.subtotal || null,
      tax: h.tax || null,
      fees: h.fees || null,
      discount: h.discount || null,
      total: h.total || null,
      isCreditMemo: h.isCreditMemo,
      goodsReturned: h.isCreditMemo ? h.goodsReturned : null,
      lines: lines.map((l) => ({
        lineNumber: l.lineNumber, sku: l.sku || null, description: l.description || null, quantity: l.quantity || null, unit: l.unit || null,
        packSize: l.packSize || null, unitPrice: l.unitPrice || null, lineTotal: l.lineTotal || null, category: l.category,
      })),
    };
  }

  function save(thenApprove: boolean) {
    setMessage(null);
    start(async () => {
      const r = await saveReviewAction(props.locationId, invoice.id, payload());
      if (!r.ok) return setMessage({ tone: "bad", text: r.message });
      const v = r.version!;
      setVersion(v);
      if (!thenApprove) return setMessage({ tone: "ok", text: "Saved." });
      const a = await approveAction(props.locationId, invoice.id, v, invoice.status === "duplicate" ? overrideReason : undefined);
      if (!a.ok) {
        const issues = (a.details as { issues?: ReviewIssue[] } | undefined)?.issues;
        return setMessage({ tone: "bad", text: a.message, list: issues?.map((i) => (i.lineNumber ? `Line ${i.lineNumber}: ` : "") + i.message) });
      }
      setMessage({ tone: "ok", text: "Approved and posted. Purchases now show on the dashboard." });
    });
  }

  const ro = !editable;
  const num = (field: keyof typeof h, label: string) => (
    <label className="field">
      {label}
      <input className="cell num" inputMode="decimal" readOnly={ro} value={String(h[field])} onChange={(e) => setH({ ...h, [field]: e.target.value })} />
    </label>
  );

  return (
    <div className="stack">
      <section className="card stack">
        <h3>Invoice details</h3>
        <div className="grid2">
          <label className="field">
            Vendor
            <select disabled={ro} value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
              <option value="">{newVendor ? "New vendor…" : "Choose a vendor"}</option>
              {props.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </label>
          {!vendorId && (
            <label className="field">
              New vendor name
              <input readOnly={ro} value={newVendor} onChange={(e) => setNewVendor(e.target.value)} />
            </label>
          )}
          <label className="field">
            Invoice number
            <input className="cell" readOnly={ro} value={h.invoiceNumber} onChange={(e) => setH({ ...h, invoiceNumber: e.target.value })} />
          </label>
          <label className="field">
            Delivery date
            <input type="date" readOnly={ro} value={h.deliveryDate} onChange={(e) => setH({ ...h, deliveryDate: e.target.value })} />
          </label>
        </div>
        <div className="grid2">
          {num("subtotal", "Subtotal")}
          {num("tax", "Tax")}
          {num("fees", "Fees / freight")}
          {num("discount", "Discounts")}
          {num("total", "Invoice total")}
        </div>
        <div className="row">
          <label className="check"><input type="checkbox" disabled={ro} checked={h.isCreditMemo} onChange={(e) => setH({ ...h, isCreditMemo: e.target.checked })} /> This is a credit memo</label>
          {h.isCreditMemo && (
            <label className="check"><input type="checkbox" disabled={ro} checked={h.goodsReturned} onChange={(e) => setH({ ...h, goodsReturned: e.target.checked })} /> Physical goods were returned</label>
          )}
        </div>
        {headerIssues.length > 0 && (
          <div className="notice bad small">
            <ul>{headerIssues.map((i, n) => <li key={n}>{i.message}</li>)}</ul>
          </div>
        )}
        <p className="small muted">
          Lines add up to <b className="num">${live?.computedSubtotal.toFixed(2) ?? "—"}</b>
          {live?.computedTotal && <> · subtotal + tax + fees − discounts = <b className="num">${live.computedTotal.toFixed(2)}</b></>}
          {live?.balanced ? <span className="pill ok" style={{ marginLeft: 8 }}>Balanced</span> : <span className="pill bad" style={{ marginLeft: 8 }}>Not balanced</span>}
        </p>
      </section>

      <section className="stack">
        <div className="spread">
          <h3>Lines</h3>
          {editable && uncategorized > 0 && (
            <button type="button" className="btn secondary small" onClick={() => setLines((p) => p.map((l) => ({ ...l, category: l.category ?? "food" })))}>
              Mark {uncategorized} uncategorized as food
            </button>
          )}
        </div>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>#</th><th>SKU</th><th>Description</th><th className="num">Qty</th><th>Unit</th><th className="num">Unit price</th><th className="num">Line total</th><th>Category</th>{editable && <th></th>}
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const issues = issuesFor(l.lineNumber);
                const err = issues.some((x) => x.severity === "error");
                const flagged = (f: string) => (issues.some((x) => x.field === f) ? "flag-cell" : undefined);
                return (
                  <tr key={l.lineNumber} className={err ? "flag-error" : issues.length ? "flag-warn" : undefined}>
                    <td className="small muted" title={l.sourceRow?.row ? `Source row ${l.sourceRow.row}` : l.sourceRow?.page ? `Page ${l.sourceRow.page}` : undefined}>
                      {l.lineNumber}
                      {l.sourceRow?.row ? <div>r{l.sourceRow.row}</div> : l.sourceRow?.page ? <div>p{l.sourceRow.page}</div> : null}
                    </td>
                    <td><input className="cell" aria-label="SKU" readOnly={ro} value={l.sku ?? ""} onChange={(e) => setLine(i, { sku: e.target.value })} style={{ minWidth: 80 }} /></td>
                    <td>
                      <input className="cell" aria-label="Description" readOnly={ro} value={l.description ?? ""} onChange={(e) => setLine(i, { description: e.target.value })} style={{ minWidth: 180 }} />
                      {issues.map((x, n) => <div key={n} className={`small ${x.severity === "error" ? "" : "muted"}`} style={{ color: x.severity === "error" ? "var(--bad)" : undefined }}>{x.message}</div>)}
                    </td>
                    <td className={flagged("quantity")}><input className="cell num" aria-label="Quantity" inputMode="decimal" readOnly={ro} value={l.quantity ?? ""} onChange={(e) => setLine(i, { quantity: e.target.value })} style={{ width: 70 }} /></td>
                    <td><input className="cell" aria-label="Unit" readOnly={ro} value={l.unit ?? ""} onChange={(e) => setLine(i, { unit: e.target.value })} style={{ width: 56 }} /></td>
                    <td className={flagged("unitPrice")}><input className="cell num" aria-label="Unit price" inputMode="decimal" readOnly={ro} value={l.unitPrice ?? ""} onChange={(e) => setLine(i, { unitPrice: e.target.value })} style={{ width: 90 }} /></td>
                    <td className={flagged("lineTotal")}><input className="cell num" aria-label="Line total" inputMode="decimal" readOnly={ro} value={l.lineTotal ?? ""} onChange={(e) => setLine(i, { lineTotal: e.target.value })} style={{ width: 96 }} /></td>
                    <td>
                      <select aria-label="Category" disabled={ro} value={l.category ?? ""} onChange={(e) => setLine(i, { category: (e.target.value || null) as SpendCategory | null })} style={{ minHeight: 34, padding: "4px 6px", borderColor: l.category ? undefined : "#e7a39d" }}>
                        <option value="">Choose…</option>
                        {SPEND_CATEGORIES.map((c) => <option key={c} value={c}>{c[0].toUpperCase() + c.slice(1)}</option>)}
                      </select>
                    </td>
                    {editable && <td><button type="button" className="btn danger small" aria-label={`Remove line ${l.lineNumber}`} onClick={() => setLines((p) => p.filter((_, j) => j !== i))}>×</button></td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {editable && (
          <button
            type="button"
            className="btn secondary small"
            style={{ justifySelf: "start" }}
            onClick={() => setLines((p) => [...p, { lineNumber: Math.max(0, ...p.map((l) => l.lineNumber)) + 1, sku: null, description: null, quantity: "", unit: null, packSize: null, unitPrice: "", lineTotal: "", category: null, confidence: null, sourceRow: null }])}
          >
            Add line
          </button>
        )}
      </section>

      {message && (
        <div className={`notice ${message.tone}`} role="status">
          {message.text}
          {message.list && <ul>{message.list.map((m, i) => <li key={i}>{m}</li>)}</ul>}
        </div>
      )}

      {editable && (
        <div className="card stack">
          {invoice.status === "duplicate" && props.canApprove && (
            <label className="field">
              Reason for approving a possible duplicate
              <input value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} placeholder="e.g. Vendor reused the invoice number for a second delivery" />
            </label>
          )}
          <div className="row">
            <button className="btn secondary" disabled={pending} onClick={() => save(false)}>Save draft</button>
            {props.canApprove ? (
              <button className="btn" disabled={pending} onClick={() => save(true)}>{pending ? "Working…" : "Approve and post"}</button>
            ) : (
              <span className="muted small">A manager approves invoices.</span>
            )}
          </div>
          <p className="small muted">Approving adds these purchases to your reports once. Corrections later post reversing entries, so history stays traceable.</p>
        </div>
      )}
    </div>
  );
}
