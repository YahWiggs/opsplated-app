"use client";
import { useEffect, useRef, useState } from "react";
import type { ScheduleResult } from "../actions";
import { ActionForm } from "../../kitchen/ui";

export interface StaffFormValues {
  name: string;
  jobTitle: string | null;
  phone: string | null;
  email: string | null;
  hireDate: string | null;
  minHoursWeek: string | null;
  maxHoursWeek: string | null;
  maxDaysWeek: number | null;
  notes: string | null;
  hourlyRate: string | null;
  salaryAmount: string | null;
  salaryPeriod: "year" | "week";
  jobs: { position: string; rate: string | null }[];
}

const num = (v: string | null) => (v === null ? "" : String(Number(v)));

/** Add or edit an employee: contact, positions with pay, and scheduling limits. Pay fields show only with permission. */
export function StaffForm({
  action,
  values,
  positions,
  payEditable,
  submitLabel,
}: {
  action: (p: ScheduleResult, f: FormData) => Promise<ScheduleResult>;
  values: StaffFormValues | null;
  positions: string[];
  payEditable: boolean;
  submitLabel: string;
}) {
  const [jobs, setJobs] = useState(values?.jobs.map((j) => ({ position: j.position, rate: j.rate === null ? "" : num(j.rate) })) ?? []);
  const startType = values?.salaryAmount ? "salary" : "hourly";
  const [payType, setPayType] = useState(startType);
  const payTypeRef = useRef<HTMLSelectElement>(null);
  // Adding someone clears the form, which must bring the matching pay fields back too.
  useEffect(() => {
    const form = payTypeRef.current?.form;
    const onReset = () => setPayType(startType);
    form?.addEventListener("reset", onReset);
    return () => form?.removeEventListener("reset", onReset);
  }, [startType]);
  const salaried = payType === "salary";
  return (
    <ActionForm action={action} submitLabel={submitLabel} resetOnSuccess={!values}>
      <datalist id="positions-list">{positions.map((p) => <option key={p} value={p} />)}</datalist>
      <div className="grid2">
        <label className="field">Name<input name="name" defaultValue={values?.name ?? ""} required maxLength={80} autoComplete="off" /></label>
        <label className="field">Main position<input name="jobTitle" list="positions-list" defaultValue={values?.jobTitle ?? ""} placeholder="Cashier, Line, Baker…" /></label>
        {payEditable && (
          <label className="field">Paid by
            <select ref={payTypeRef} name="payType" value={payType} onChange={(e) => setPayType(e.target.value)}>
              <option value="hourly">Hourly rate</option>
              <option value="salary">Salary</option>
            </select>
          </label>
        )}
        {payEditable && !salaried && <label className="field">Pay rate ($/hr)<input name="hourlyRate" inputMode="decimal" defaultValue={num(values?.hourlyRate ?? null)} placeholder="12.00" /></label>}
        {payEditable && salaried && (
          <>
            <label className="field">Salary ($)<input name="salaryAmount" inputMode="decimal" required defaultValue={num(values?.salaryAmount ?? null)} placeholder="45000" /></label>
            <label className="field">Salary is per
              <select name="salaryPeriod" defaultValue={values?.salaryPeriod ?? "year"}>
                <option value="year">Year</option>
                <option value="week">Week</option>
              </select>
            </label>
          </>
        )}
        <label className="field">Cell phone<input name="phone" type="tel" defaultValue={values?.phone ?? ""} /></label>
        <label className="field">Email<input name="email" type="email" defaultValue={values?.email ?? ""} /></label>
        <label className="field">Hire date<input name="hireDate" type="date" defaultValue={values?.hireDate ?? ""} /></label>
        <label className="field">Min hours / week<input name="minHoursWeek" inputMode="decimal" defaultValue={num(values?.minHoursWeek ?? null)} placeholder="—" /></label>
        <label className="field">Max hours / week<input name="maxHoursWeek" inputMode="decimal" defaultValue={num(values?.maxHoursWeek ?? null)} placeholder="—" /></label>
        <label className="field">Max days / week<input name="maxDaysWeek" inputMode="numeric" defaultValue={values?.maxDaysWeek ?? ""} placeholder="—" /></label>
      </div>
      {payEditable && salaried && <p className="small muted">Labor cost uses their weekly salary however many hours they work, with no overtime added. If they work at two stores, enter only this store&apos;s share.</p>}
      <div className="stack" style={{ gap: 8 }}>
        <strong className="small">Other positions they can work{payEditable && !salaried ? " (with their own rate if it pays differently)" : ""}</strong>
        {jobs.map((j, i) => (
          <div key={i} className="jobs-row">
            <label className="field">Position<input name="jobPosition" list="positions-list" value={j.position} onChange={(e) => setJobs(jobs.map((x, k) => (k === i ? { ...x, position: e.target.value } : x)))} /></label>
            {payEditable && !salaried ? (
              <label className="field">Rate ($/hr)<input name="jobRate" inputMode="decimal" value={j.rate} placeholder="Same as base" onChange={(e) => setJobs(jobs.map((x, k) => (k === i ? { ...x, rate: e.target.value } : x)))} /></label>
            ) : (
              <input type="hidden" name="jobRate" value={j.rate} />
            )}
            <button type="button" className="btn small secondary" onClick={() => setJobs(jobs.filter((_, k) => k !== i))} aria-label={`Remove ${j.position || "position"}`}>Remove</button>
          </div>
        ))}
        <div><button type="button" className="btn small secondary" onClick={() => setJobs([...jobs, { position: "", rate: "" }])}>+ Add position</button></div>
      </div>
      <label className="field">Manager notes <span className="muted small">(only managers see these)</span><textarea name="notes" rows={2} defaultValue={values?.notes ?? ""} placeholder="Closes Fridays only, training on grill, school until June…" /></label>
    </ActionForm>
  );
}
