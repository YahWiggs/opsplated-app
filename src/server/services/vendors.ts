import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { vendors } from "@/db/schema";
import { normalizeVendorName, STANDARD_VENDORS } from "@/domain/vendors";

/** Add the standard vendors (BJ's, Sam's Club...) an organization doesn't have yet. Deleted ones stay deleted. */
export async function ensureStandardVendors(db: DbOrTx, organizationId: string) {
  const want = STANDARD_VENDORS.map((v) => ({ name: v.name, normalizedName: normalizeVendorName(v.name) }));
  const have = await db
    .select({ normalizedName: vendors.normalizedName })
    .from(vendors)
    .where(and(eq(vendors.organizationId, organizationId), inArray(vendors.normalizedName, want.map((w) => w.normalizedName))));
  const missing = want.filter((w) => !have.some((h) => h.normalizedName === w.normalizedName));
  if (missing.length) await db.insert(vendors).values(missing.map((m) => ({ organizationId, ...m }))).onConflictDoNothing();
}

