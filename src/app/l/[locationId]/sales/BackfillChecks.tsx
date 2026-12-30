"use client";
import { useState, useTransition } from "react";
import { backfillCheckCountsAction } from "./actions";

/** One-time: read check counts from QU files uploaded before average check existed. */
export function BackfillChecks({ locationId, missing }: { locationId: string; missing: number }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="notice info small row">
      <span>{missing} uploaded QU report{missing === 1 ? " has" : "s have"} no check count yet, so average check can&apos;t use {missing === 1 ? "it" : "them"}.</span>
      <button
        className="btn small secondary"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await backfillCheckCountsAction(locationId);
            setMsg(r && r.ok ? `Filled ${r.filled ?? 0} report(s).` : (r && !r.ok && r.message) || "Something went wrong.");
          })
        }
      >
        {pending ? "Reading files…" : "Read check counts from the files"}
      </button>
      {msg && <span>{msg}</span>}
    </div>
  );
}
