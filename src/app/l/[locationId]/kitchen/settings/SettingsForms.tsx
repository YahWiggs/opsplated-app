"use client";
import type { KitchenResult } from "../actions";
import { ActionForm } from "../ui";

type Action = (p: KitchenResult, f: FormData) => Promise<KitchenResult>;

export function ToggleForm({ action, name, items, on, submitLabel }: { action: Action; name: string; items: { key: string; label: string }[]; on: string[]; submitLabel: string }) {
  return (
    <ActionForm action={action} submitLabel={submitLabel}>
      {items.map((i) => (
        <label key={i.key} className="check"><input type="checkbox" name={name} value={i.key} defaultChecked={on.includes(i.key)} /> {i.label}</label>
      ))}
    </ActionForm>
  );
}
