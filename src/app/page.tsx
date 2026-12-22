import type { Metadata } from "next";
import { Landing } from "@/components/landing/Landing";
import { isSignedIn } from "@/server/auth";
import { billingEnabled } from "@/server/stripe";

export const metadata: Metadata = {
  title: { absolute: "OpsPlated · Know your restaurant's food cost every week" },
  description:
    "One app for restaurant invoices, sales, inventory, food cost, labor, scheduling, tips, checklists and temp logs. Works on any phone, with logins for your whole team.",
};

export default async function Home() {
  return <Landing signedIn={await isSignedIn()} showPricing={billingEnabled()} />;
}
