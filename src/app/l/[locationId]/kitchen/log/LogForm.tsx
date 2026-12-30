"use client";
import type { KitchenResult } from "../actions";
import { LOG_CATEGORY_LABEL } from "../labels";
import { ActionForm } from "../ui";

export function LogForm({ action }: { action: (p: KitchenResult, f: FormData) => Promise<KitchenResult> }) {
  return (
    <ActionForm action={action} submitLabel="Add to log" resetOnSuccess>
      <div className="grid2">
        <label className="field">Type
          <select name="category" defaultValue="general">{Object.entries(LOG_CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="field">Initials<input name="initials" maxLength={8} autoComplete="off" /></label>
      </div>
      <label className="field">Note<textarea name="body" rows={3} required placeholder="Walk-in door gasket torn, called repair. Short one on the line at close…" /></label>
    </ActionForm>
  );
}
