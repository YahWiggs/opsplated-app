import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Not included in your login" };

export default async function NoAccess({ params }: PageProps<"/l/[locationId]/no-access">) {
  const { locationId } = await params;
  return (
    <div className="stack" style={{ maxWidth: 560 }}>
      <h1>Not included in your login</h1>
      <div className="card stack">
        <p>Your login doesn&apos;t include that page. If you need it, ask an owner or manager to turn it on for you on the Team page.</p>
        <Link className="btn" href={`/l/${locationId}`}>Go to home</Link>
      </div>
    </div>
  );
}
