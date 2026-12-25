"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

interface Props {
  endpoint: string;
  accept: string;
  allowCamera?: boolean;
  extraFields?: Record<string, string>;
  label: string;
  /** After a single successful upload, go to `${prefix}/${json[key].id}`. */
  next?: { key: string; prefix: string };
}

type Item = { name: string; state: "uploading" | "done" | "error"; message?: string };

export function Uploader({ endpoint, accept, allowCamera, extraFields, label, next }: Props) {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>([]);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);

  async function send(files: FileList | null) {
    if (!files?.length) return;
    const list = Array.from(files);
    setItems((prev) => [...list.map((f) => ({ name: f.name, state: "uploading" as const })), ...prev]);
    let lastHref: string | null = null;
    for (const f of list) {
      const body = new FormData();
      body.set("file", f);
      for (const [k, v] of Object.entries(extraFields ?? {})) body.set(k, v);
      let item: Item;
      try {
        const res = await fetch(endpoint, { method: "POST", body });
        const json = await res.json().catch(() => ({}));
        if (res.ok) {
          item = { name: f.name, state: "done", message: typeof json?.message === "string" ? json.message : undefined };
          const id = (json?.[next?.key ?? ""] as { id?: string } | undefined)?.id;
          lastHref = next && id ? `${next.prefix}/${id}` : null;
        } else {
          const details = json?.error?.details?.rows as { row: number; errors: string[] }[] | undefined;
          const list = json?.error?.details?.errors as string[] | undefined;
          item = {
            name: f.name,
            state: "error",
            message:
              (json?.error?.message ?? "Upload failed.") +
              (details ? " " + details.map((d) => `Row ${d.row}: ${d.errors.join(" ")}`).join(" ") : "") +
              (Array.isArray(list) ? " " + list.slice(0, 10).join(" ") : ""),
          };
        }
      } catch {
        item = { name: f.name, state: "error", message: "No connection. Try again." };
      }
      setItems((prev) => prev.map((p) => (p.name === f.name && p.state === "uploading" ? item : p)));
    }
    if (list.length === 1 && lastHref) router.push(lastHref);
    else router.refresh();
  }

  return (
    <div
      className={`dropzone ${drag ? "active" : ""}`}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); send(e.dataTransfer.files); }}
    >
      <b>{label}</b>
      <div className="row" style={{ justifyContent: "center" }}>
        {allowCamera && (
          <>
            <button type="button" className="btn" onClick={() => camRef.current?.click()}>Take a photo</button>
            <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { send(e.target.files); e.target.value = ""; }} />
          </>
        )}
        <button type="button" className={allowCamera ? "btn secondary" : "btn"} onClick={() => fileRef.current?.click()}>Choose files</button>
        <input ref={fileRef} type="file" accept={accept} multiple hidden onChange={(e) => { send(e.target.files); e.target.value = ""; }} />
      </div>
      <span className="muted small">or drag files here · up to 15 MB each</span>
      {items.length > 0 && (
        <ul style={{ listStyle: "none", padding: 0, margin: 0, width: "100%", textAlign: "left" }} aria-live="polite">
          {items.map((i, n) => (
            <li key={n} className={`notice ${i.state === "error" ? "bad" : i.state === "done" ? "ok" : "info"}`} style={{ marginTop: 6 }}>
              <b>{i.name}</b>: {i.state === "uploading" ? "Uploading…" : i.state === "done" ? (i.message ?? "Uploaded") : i.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
