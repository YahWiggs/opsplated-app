import type { Metadata } from "next";
import { ToolkitPage } from "@/components/landing/ToolkitPage";
import { isSignedIn } from "@/server/auth";
import { billingEnabled } from "@/server/stripe";

export const metadata: Metadata = {
  title: "Excel Toolkit for restaurant managers",
  description: "Forty-one Excel tools for restaurant managers, a playbook and printable posters. Pay once and keep the files.",
};

export default async function Toolkit() {
  return <ToolkitPage signedIn={await isSignedIn()} showPricing={billingEnabled()} />;
}
