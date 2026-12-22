import type { Metadata } from "next";
import Link from "next/link";
import { prepItemRuleList } from "@/server/services/prepSheets";
import { requireLocationCtx } from "@/server/session";
import { savePrepItemRuleAction } from "../../actions";
import { RulesEditor } from "./RulesEditor";

export const metadata: Metadata = { title: "Prep item rules" };

export default async function PrepItemRules({ params }: PageProps<"/l/[locationId]/kitchen/prep/rules">) {
  const { locationId } = await params;
  const { ctx, db } = await requireLocationCtx(locationId, ["ops:manage"]);
  const items = await prepItemRuleList(db, ctx);
  return (
    <div className="stack">
      <p className="small"><Link href={`/l/${locationId}/kitchen/prep`}>← Prep sheet</Link></p>
      <h1>Item rules</h1>
      <p className="muted">
        Most items follow the store estimate settings. Give an item its own rule when it&apos;s made fresh through the day (only enough until 1 PM), made daily, counted in bags with a most-per-day limit, or always the same amount. Saving refreshes today&apos;s and tomorrow&apos;s sheets.
      </p>
      <RulesEditor action={savePrepItemRuleAction.bind(null, locationId)} items={items} />
    </div>
  );
}
