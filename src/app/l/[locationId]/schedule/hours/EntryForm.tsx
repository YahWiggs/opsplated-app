"use client";
import { useState } from "react";
import type { KitchenResult } from "../../kitchen/run";
import { ActionButton, ActionForm } from "../../kitchen/ui";
import { Modal } from "../Modal";

interface Values {
  date: string;
  inTime: string;
  outTime: string;
  breakMinutes: number;
  note: string;
}

/** A button that opens the form to add or fix one clock-in. Closes itself once saved. */
export function EntryForm({
  label,
  title,
  values,
  save,
  remove,
}: {
  label: string;
  title: string;
  values: Values;
  save: (p: KitchenResult, f: FormData) => Promise<KitchenResult>;
  remove?: () => Promise<KitchenResult>;
}) {
  const [open, setOpen] = useState(false);
  const closing = async (r: Promise<KitchenResult>) => {
    const res = await r;
    if (res?.ok) setOpen(false);
    return res;
  };
  return (
    <>
      <button type="button" className="btn small secondary" onClick={() => setOpen(true)}>{label}</button>
      {open && (
        <Modal title={title} onClose={() => setOpen(false)}>
          <ActionForm action={(p, f) => closing(save(p, f))} submitLabel="Save times" className="stack">
            <div className="grid2">
              <label className="field">Day they clocked in<input type="date" name="date" defaultValue={values.date} required /></label>
              <label className="field">Clock in<input type="time" name="inTime" defaultValue={values.inTime} required /></label>
              <label className="field">Clock out<input type="time" name="outTime" defaultValue={values.outTime} /></label>
              <label className="field">Unpaid break (min)<input name="breakMinutes" inputMode="numeric" defaultValue={values.breakMinutes || ""} placeholder="0" /></label>
            </div>
            <label className="field">Note<input name="note" maxLength={300} defaultValue={values.note} placeholder="Forgot to clock out" /></label>
            <p className="small muted">An out time earlier than the in time means after midnight. Leave it blank only if they&apos;re still working.</p>
          </ActionForm>
          {remove && <ActionButton run={() => closing(remove())} label="Delete this clock-in" confirm="Delete these hours?" tone="danger" />}
        </Modal>
      )}
    </>
  );
}
