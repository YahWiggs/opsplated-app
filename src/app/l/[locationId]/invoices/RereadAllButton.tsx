"use client";
import { useState, useTransition } from "react";
import { rereadAllAction } from "./actions";

/** Re-read every spreadsheet upload whose drafts nobody has changed yet. */
export function RereadAllButton({ locationId, count }: { locationId: string; count: number }) {
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (message) return <p className="small" role="status">{message}</p>;
  if (!confirming) {
    return (
      <button className="btn secondary small" onClick={() => setConfirming(true)}>
        Read {count} {count === 1 ? "spreadsheet" : "spreadsheets"} again with new vendor formats
      </button>
    );
  }
  return (
    <div className="row">
      <span className="small">
        The app learned new vendor formats. This reads {count === 1 ? "that file" : `those ${count} files`} again. Only files whose drafts nobody has edited are included.
      </span>
      <button
        className="btn small"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await rereadAllAction(locationId);
            setMessage(r.ok ? `Reading ${r.queued ?? 0} files again. Refresh in a minute to see the results.` : r.message);
          })
        }
      >
        Read again
      </button>
      <button type="button" className="btn secondary small" onClick={() => setConfirming(false)}>Cancel</button>
    </div>
  );
}
