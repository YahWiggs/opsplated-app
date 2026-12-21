import type { Metadata } from "next";
import Link from "next/link";
import { prepSheetItems } from "@/server/services/prepSheets";
import { requireLocationCtx } from "@/server/session";
import { savePrepSheetItemsAction } from "../../actions";
import { ItemsForm } from "./ItemsForm";

export const metadata: Metadata = { title: "Prep sheet items" };

export default async function PrepSheetItems({ params }: PageProps<"/l/[locationId]/kitchen/prep/items">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["ops:manage"]);
  const items = await prepSheetItems(db, ctx);
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/kitchen/prep`}>← Prep sheet</Link></p>
      <h1>Items on the prep sheet</h1>
      <p className="muted">
        Untick what you don&apos;t want on the prep sheet, and tick items to add them back any time. Everything is on the sheet until you change it. New ingredients and recipes show up here and go on the sheet automatically.
      </p>
      {items.length ? <ItemsForm action={savePrepSheetItemsAction.bind(null, locationId)} items={items} /> : <div className="notice info">Add ingredients and recipes first. The prep sheet is built from them.</div>}
    </div>
  );
}
