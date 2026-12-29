import type { Metadata } from "next";
import Link from "next/link";
import { prepExtrasPage } from "@/server/services/prepSheets";
import { requireLocationCtx } from "@/server/session";
import { addPrepExtraAction, deletePrepExtraAction } from "../../actions";
import { ExtrasForm, ExtrasList } from "./ExtrasForm";

export const metadata: Metadata = { title: "Caterings and extras" };

export default async function PrepExtras({ params }: PageProps<"/l/[locationId]/kitchen/prep/extras">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["kitchen:prep"]);
  const { today, items, extras } = await prepExtrasPage(db, ctx);
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/kitchen/prep`}>← Prep sheet</Link></p>
      <h1>Caterings and extras</h1>
      <p className="muted">
        Add a set amount of an item to a day&apos;s prep sheet, on top of the estimate. For example, 50 small sourdough buns for a catering tomorrow. Add it as soon as you know, for any day up to 90 days ahead, and it shows on that day&apos;s sheet. These are for your store only.
      </p>
      <ExtrasForm action={addPrepExtraAction.bind(null, locationId)} items={items} today={today} />
      <ExtrasList extras={extras} remove={deletePrepExtraAction.bind(null, locationId)} />
    </div>
  );
}
