import type { Metadata } from "next";
import Link from "next/link";
import { prepSheetItems } from "@/server/services/prepSheets";
import { requireLocationCtx } from "@/server/session";
import { savePrepSheetItemsAction } from "../../actions";
import { ItemsForm } from "./ItemsForm";

export const metadata: Metadata = { title: "Everyday prep items" };

export default async function PrepSheetItems({ params }: PageProps<"/l/[locationId]/kitchen/prep/items">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["ops:manage"]);
  const { items, saved } = await prepSheetItems(db, ctx);
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/kitchen/prep`}>← Prep sheet</Link></p>
      <h1>Everyday prep sheet</h1>
      <p className="muted">
        Tick the items you prep every day and save once. Every new prep sheet starts with these, and your team can add more items for a single day from the sheet itself. New ingredients and recipes show up here unticked, so they never join the sheet on their own.{!saved && " You haven't saved an everyday list yet, so sheets still list everything ticked below."}
      </p>
      {items.length ? <ItemsForm action={savePrepSheetItemsAction.bind(null, locationId)} items={items} /> : <div className="notice info">Add ingredients and recipes first. The prep sheet is built from them.</div>}
    </div>
  );
}
