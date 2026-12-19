"use client";
import { useState } from "react";
import { Uploader } from "@/components/Uploader";

/** Labor upload with optional pay period dates, for payroll summaries that have no date per row. */
export function LaborUpload({ locationId }: { locationId: string }) {
  const [periodStart, setStart] = useState("");
  const [periodEnd, setEnd] = useState("");
  return (
    <div className="stack">
      <Uploader
        endpoint={`/api/locations/${locationId}/labor`}
        accept=".csv,.xlsx"
        label="Upload a labor file (time cards or payroll summary)"
        extraFields={{ periodStart, periodEnd }}
        next={{ key: "report", prefix: `/l/${locationId}/labor` }}
      />
      <details className="card">
        <summary><b>File has no dates on each row?</b> <span className="muted small">Enter the pay period first</span></summary>
        <div className="grid2" style={{ marginTop: 10 }}>
          <label className="field">Pay period start<input type="date" value={periodStart} onChange={(e) => setStart(e.target.value)} /></label>
          <label className="field">Pay period end<input type="date" value={periodEnd} min={periodStart || undefined} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
        <p className="small muted">Payroll summaries list one total per person. If the period is printed at the top of the file (for example &quot;Pay Period: 12/01/2026 - 12/14/2026&quot;) we read it from there.</p>
      </details>
    </div>
  );
}
