"use client";
import { useSearchParams } from "next/navigation";
import { VIEW_ONLY_PARAM } from "@/domain/viewAs";

/** Stays on top of every page while an owner is viewing the app as someone else. */
export function ViewAsBanner({ locationId, userId, name, role }: { locationId: string; userId: string; name: string; role: string }) {
  const blocked = useSearchParams().has(VIEW_ONLY_PARAM);
  return (
    <div className="viewbar no-print" role="status">
      <div className="viewbar-text">
        <b>Viewing as {name}</b> <span className="viewbar-role">({role})</span>
        <div className="small">{blocked ? <b>Nothing was saved. This view is look-only.</b> : "Look only. Changes won't save."}</div>
      </div>
      <form method="post" action="/api/view-as">
        <input type="hidden" name="intent" value="stop" />
        <input type="hidden" name="locationId" value={locationId} />
        <input type="hidden" name="userId" value={userId} />
        <button className="btn small">Stop viewing</button>
      </form>
    </div>
  );
}
