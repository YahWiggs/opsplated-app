"use client";
import { useCallback, useRef, useState, useTransition, type ReactNode } from "react";
import { deleteUploadsAction } from "./actions";

/**
 * Wraps the server-rendered invoice table. Rows that may be deleted carry a
 * checkbox with data-bulk-row (value = invoice id, data-doc = file id); the
 * header checkbox carries data-bulk-all. Selection is read from the DOM so the
 * table itself stays a server component.
 */
export function BulkDelete({ locationId, children }: { locationId: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<{ invoices: number; files: number }>({ invoices: 0, files: 0 });
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  const boxes = () => [...(ref.current?.querySelectorAll<HTMLInputElement>("input[data-bulk-row]") ?? [])];
  const recount = useCallback(() => {
    const checked = boxes().filter((b) => b.checked);
    setSelected({ invoices: checked.length, files: new Set(checked.map((b) => b.dataset.doc)).size });
    const all = ref.current?.querySelector<HTMLInputElement>("input[data-bulk-all]");
    if (all) {
      const total = boxes().length;
      all.checked = total > 0 && checked.length === total;
      all.indeterminate = checked.length > 0 && checked.length < total;
    }
  }, []);

  const onChange = (e: React.ChangeEvent<HTMLDivElement>) => {
    const t = e.target as unknown as HTMLInputElement;
    if (t.dataset.bulkAll !== undefined) boxes().forEach((b) => (b.checked = t.checked));
    if (t.dataset.bulkAll !== undefined || t.dataset.bulkRow !== undefined) {
      setConfirming(false);
      setMessage(null);
      recount();
    }
  };

  const run = () =>
    start(async () => {
      const ids = boxes().filter((b) => b.checked).map((b) => b.value);
      const r = await deleteUploadsAction(locationId, ids);
      setConfirming(false);
      if (!r.ok) return setMessage(r.message);
      const parts = [`Deleted ${r.filesDeleted} ${r.filesDeleted === 1 ? "file" : "files"} (${r.invoicesDeleted} ${r.invoicesDeleted === 1 ? "invoice" : "invoices"}).`];
      if (r.skipped?.length) parts.push(`${r.skipped.length} skipped: ${r.skipped.map((s) => `${s.fileName ?? "a file"} (${s.reason})`).join("; ")}`);
      setMessage(parts.join(" "));
      // The page refreshes with the remaining rows; clear what is left checked.
      requestAnimationFrame(recount);
    });

  return (
    <div className="stack" ref={ref} onChange={onChange}>
      {(selected.invoices > 0 || message) && (
        <div className="row" role="region" aria-label="Selected invoices">
          {selected.invoices > 0 && !confirming && (
            <>
              <span className="small">
                {selected.invoices} selected{selected.files !== selected.invoices && ` from ${selected.files} files`}
              </span>
              <button type="button" className="btn danger small" onClick={() => setConfirming(true)}>Delete selected</button>
            </>
          )}
          {confirming && (
            <>
              <span className="small">
                Delete {selected.files} {selected.files === 1 ? "file" : "files"} and every invoice read from {selected.files === 1 ? "it" : "them"}? Approved invoices have their purchases and stock taken back off your totals. You can upload them again afterwards.
              </span>
              <button type="button" className="btn danger small" disabled={pending} onClick={run}>{pending ? "Deleting…" : "Delete"}</button>
              <button type="button" className="btn secondary small" disabled={pending} onClick={() => setConfirming(false)}>Cancel</button>
            </>
          )}
          {message && <span className="small" role="status">{message}</span>}
        </div>
      )}
      {children}
    </div>
  );
}
