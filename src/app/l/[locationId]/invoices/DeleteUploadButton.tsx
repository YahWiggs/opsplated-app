"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteUploadAction } from "./actions";

/** Delete a mistaken upload and every draft read from it, after an inline confirmation. */
export function DeleteUploadButton({
  locationId,
  invoiceId,
  fileName,
  invoiceCount,
  redirectTo,
  compact = false,
  posted = false,
}: {
  locationId: string;
  invoiceId: string;
  fileName: string;
  /** Drafts read from the same file, when known. */
  invoiceCount?: number;
  /** Where to go afterwards; omit to stay and refresh. */
  redirectTo?: string;
  compact?: boolean;
  /** The invoice is approved, so deleting it takes its purchases and stock back off the books. */
  posted?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const size = compact ? " small" : "";

  if (!confirming) {
    return (
      <button type="button" className={`btn secondary${size}`} onClick={() => setConfirming(true)} aria-label={`Delete upload ${fileName}`}>
        Delete
      </button>
    );
  }
  return (
    <div className="stack" style={{ maxWidth: 360 }}>
      <p className="small">
        Delete {fileName}
        {invoiceCount && invoiceCount > 1 ? ` and all ${invoiceCount} invoices read from it` : " and the invoice read from it"}?
        {posted && " Its purchases and stock are taken back off your totals."} You can upload it again afterwards.
      </p>
      <div className="row">
        <button
          type="button"
          className={`btn danger${size}`}
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await deleteUploadAction(locationId, invoiceId);
              if (!r.ok) setError(r.message);
              else if (redirectTo) router.push(redirectTo);
              else setConfirming(false);
            })
          }
        >
          {pending ? "Deleting…" : "Delete upload"}
        </button>
        <button type="button" className={`btn secondary${size}`} onClick={() => setConfirming(false)}>Cancel</button>
      </div>
      {error && <p className="small" role="alert" style={{ color: "var(--bad)" }}>{error}</p>}
    </div>
  );
}
