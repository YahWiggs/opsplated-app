"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteLaborAction } from "@/app/l/[locationId]/labor/actions";
import { deleteSalesAction } from "@/app/l/[locationId]/sales/actions";
import { deleteItemSalesAction } from "@/app/l/[locationId]/sales/items/actions";

const ACTIONS = {
  sales: deleteSalesAction,
  "item-sales": deleteItemSalesAction,
  labor: deleteLaborAction,
} as const;

/**
 * Delete an uploaded sales, item sales or labor report (and its file), at any
 * status, after an inline confirmation. The server re-checks permissions.
 */
export function DeleteRecordButton({
  kind,
  locationId,
  id,
  label,
  approved = false,
  redirectTo,
  compact = false,
}: {
  kind: keyof typeof ACTIONS;
  locationId: string;
  id: string;
  /** What is being deleted, e.g. the file name or the dates. */
  label: string;
  /** Its figures currently count toward totals. */
  approved?: boolean;
  /** Where to go afterwards; omit to stay and refresh. */
  redirectTo?: string;
  compact?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const size = compact ? " small" : "";

  if (!confirming) {
    return (
      <button type="button" className={`btn secondary${size}`} onClick={() => setConfirming(true)} aria-label={`Delete ${label}`}>
        Delete
      </button>
    );
  }
  return (
    <div className="stack" style={{ maxWidth: 360 }}>
      <p className="small">
        Delete {label}?{approved && " Its figures stop counting toward your totals."} Anything it replaced earlier stays replaced. You can upload the file again afterwards.
      </p>
      <div className="row">
        <button
          type="button"
          className={`btn danger${size}`}
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await ACTIONS[kind](locationId, id);
              if (r && !r.ok) setError(r.message);
              else if (redirectTo) router.push(redirectTo);
              else setConfirming(false);
            })
          }
        >
          {pending ? "Deleting…" : "Delete"}
        </button>
        <button type="button" className={`btn secondary${size}`} disabled={pending} onClick={() => setConfirming(false)}>Cancel</button>
      </div>
      {error && <p className="small" role="alert" style={{ color: "var(--bad)" }}>{error}</p>}
    </div>
  );
}
