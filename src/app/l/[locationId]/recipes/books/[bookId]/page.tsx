import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { locations } from "@/db/schema";
import { businessDate } from "@/domain/calendar";
import { shortDate } from "@/lib/format";
import { can } from "@/server/access";
import { BOOK_SOURCE_LABEL, getRecipeBookDetail } from "@/server/services/recipes";
import { requireLocationCtx } from "@/server/session";
import { RenameBook } from "../../RenameBook";

export const metadata: Metadata = { title: "Recipe book" };

const STATUS: Record<string, { text: string; tone: string }> = {
  "in use": { text: "In use", tone: "ok" },
  upcoming: { text: "Upcoming", tone: "warn" },
  replaced: { text: "Replaced", tone: "" },
};

export default async function RecipeBookPage({ params, searchParams }: PageProps<"/l/[locationId]/recipes/books/[bookId]">) {
  const { locationId, bookId } = await params;
  const everything = (await searchParams).all === "1";
  const { ctx, db } = await requireLocationCtx(locationId, ["inventory:manage", "reports:read"]);
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const today = businessDate(new Date(), loc.timezone, loc.businessDayCutoff);
  const base = `/l/${locationId}/recipes`;
  const d = await getRecipeBookDetail(db, ctx, bookId, today, everything).catch(() => null);
  if (!d) return <div className="card">Recipe book not found. <Link href={base}>Back</Link></div>;
  const { book, rows } = d;
  const manage = can(ctx, "inventory:manage");
  const table = (kind: "menu" | "prep") => {
    const list = rows.filter((r) => r.kind === kind);
    if (!list.length) return <div className="card muted">None in this book.</div>;
    return (
      <div className="tablewrap">
        <table>
          <thead><tr><th>Recipe</th><th>Version</th><th>Starts</th><th>Makes</th><th>Status</th>{everything && <th>From book</th>}</tr></thead>
          <tbody>
            {list.map((r) => (
              <tr key={`${r.recipeId}:${r.version}`}>
                <td><Link href={`${base}/${r.recipeId}`}>{r.name}</Link></td>
                <td>v{r.version}</td>
                <td>{shortDate(r.effectiveFrom)}</td>
                <td>{Number(r.yieldQuantity)} {r.yieldUnit}</td>
                <td><span className={`pill ${STATUS[r.status].tone}`}>{STATUS[r.status].text}</span>{r.replacedBy ? <span className="small muted"> by v{r.replacedBy}</span> : null}</td>
                {everything && <td className="small">{r.bookId ? (r.bookId === book?.id ? "This book" : <Link href={`${base}/books/${r.bookId}`}>{r.bookName}</Link>) : "—"}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };
  return (
    <div className="stack">
      <p className="small"><Link href={base}>← Recipe books</Link></p>
      <div className="spread">
        <h1>{book ? book.name : "Recipes not in a book"}</h1>
        {manage && <Link className="btn" href={`${base}/new${book ? `?book=${book.id}` : ""}`}>New recipe</Link>}
      </div>
      {book && (
        <p className="small muted">
          Starts {shortDate(book.effectiveFrom)} · {BOOK_SOURCE_LABEL[book.source] ?? book.source}
          {book.notes ? ` · ${book.notes}` : ""}
        </p>
      )}
      {book && (
        <p className="small">
          {everything ? (
            <>Showing every recipe in use on {shortDate(book.effectiveFrom)}, including ones from earlier books. <Link href={`${base}/books/${book.id}`}>Show only this book&apos;s changes</Link></>
          ) : (
            <>Showing the {rows.length} recipe version{rows.length === 1 ? "" : "s"} added or changed in this book. Recipes it didn&apos;t touch keep their version from an earlier book. <Link href={`${base}/books/${book.id}?all=1`}>Show every recipe in use on this date</Link></>
          )}
        </p>
      )}
      <h2>Menu items</h2>
      {table("menu")}
      <h2>Prep recipes</h2>
      {table("prep")}
      <p className="small muted">Open a recipe to see its ingredients, cost and every version.</p>
      {manage && book && <RenameBook locationId={locationId} bookId={book.id} name={book.name} notes={book.notes ?? ""} />}
    </div>
  );
}
