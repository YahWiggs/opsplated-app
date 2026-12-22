import type { Metadata } from "next";
import { Landing } from "@/components/landing/Landing";
import { getSessionUser } from "@/server/auth";
import { billingEnabled } from "@/server/stripe";

export const metadata: Metadata = {
  title: { absolute: "OpsPlated · Restaurant Manager's Toolkit and app" },
  description:
    "Forty-one Excel tools for restaurant managers, and the OpsPlated web app for invoices, sales, inventory, food cost, labor, scheduling and temp logs.",
};

export default async function Home() {
  // The public home page must render even if the database is unreachable.
  let signedIn = false;
  try {
    signedIn = Boolean(await getSessionUser());
  } catch {
    signedIn = false;
  }
  return <Landing signedIn={signedIn} showPricing={billingEnabled()} />;
}
