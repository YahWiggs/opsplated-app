import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { locations } from "@/db/schema";
import { businessDate } from "@/domain/calendar";
import { shortDate } from "@/lib/format";
import { can } from "@/server/access";
import { appliedVersions, isPlatformAdmin, listTemplates } from "@/server/services/franchiseTemplates";
import { BOOK_SOURCE_LABEL, listRecipeBooks, searchRecipes } from "@/server/services/recipes";
import { requireLocationCtx } from "@/server/session";
import { Uploader } from "@/components/Uploader";
import { ApplyFranchiseSet, ShareAdditions } from "./FranchiseSets";

// Adding a franchise recipe set can take a while on a cold database.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Recipes" };

/**
 * The recipes tab opens on recipe books (one row per update, e.g. "Schlotzsky's Q4 2026"),
 * not on every recipe. Recipes and costs are only loaded when a book or recipe is opened.
 */
export default async function Recipes({ params, searchParams }: PageProps<"/l/[locationId]/recipes">) {
  const { locationId } = await params;
  const q = String((await searchParams).q ?? "").trim();
  const { ctx, db } = await requireLocationCtx(locationId, ["inventory:manage", "reports:read"]);
  const [loc] = await db.select().from(locations).where(eq(locations.id, ctx.locationId));
  const today = businessDate(new Date(), loc.timezone, loc.businessDayCutoff);
  const manage = can(ctx, "inventory:manage");
  const admin = isPlatformAdmin(ctx.userId);
  const [{ books, versionsWithoutBook }, found, sets, applied] = await Promise.all([
    listRecipeBooks(db, ctx, today),
    q ? searchRecipes(db, ctx, q) : Promise.resolve(null),
    manage ? listTemplates(db) : Promise.resolve([]),
    manage ? appliedVersions(db, ctx) : Promise.resolve(new Map<string, number>()),
  ]);
  const base = `/l/${locationId}/recipes`;
  const current = books.find((b) => b.status === "current");
  const others = books.filter((b) => b.status !== "current");
  return (
    <div className="stack">
      <div className="spread">
        <h1>Recipes</h1>
        <div className="row">
          {manage && <Link className="btn" href={`${base}/new`}>New recipe</Link>}
          {can(ctx, "reports:export") && <a className="btn secondary" href={`/api/locations/${locationId}/recipes/export`}>Export CSV</a>}
        </div>
      </div>

      <form className="row" style={{ alignItems: "end" }} action={base}>
        <label className="field" style={{ minWidth: 260 }}>Find a recipe<input name="q" defaultValue={q} placeholder="Recipe name" /></label>
        <button className="btn secondary small">Search</button>
        {q && <Link className="small" href={base}>Clear</Link>}
      </form>
      {found && (
        found.length === 0 ? <div className="card muted">No recipes match “{q}”.</div> : (
          <ul className="card">
            {found.map((r) => <li key={r.id}><Link href={`${base}/${r.id}`}>{r.name}</Link> <span className="small muted">{r.kind === "menu" ? "menu item" : "prep"}</span></li>)}
            {found.length === 50 && <li className="small muted">Showing the first 50. Type more of the name to narrow it down.</li>}
          </ul>
        )
      )}

      <h2>Current recipes</h2>
      {current ? (
        <Link href={`${base}/books/${current.id}`} className="card stack" style={{ textDecoration: "none", color: "inherit" }}>
          <div className="spread">
            <b style={{ fontSize: "1.1em" }}>{current.name}</b>
            <span className="pill ok">In use</span>
          </div>
          <span className="small muted">
            Started {shortDate(current.effectiveFrom)} · {current.recipes} recipe{current.recipes === 1 ? "" : "s"} added or changed · {BOOK_SOURCE_LABEL[current.source] ?? current.source}
          </span>
          <span className="small">Open book →</span>
        </Link>
      ) : (
        <div className="card muted">
          No recipe books yet. {manage ? "Add a franchise recipe set, import a CSV or create a recipe below to start one." : "A manager can add recipes."}
        </div>
      )}

      {others.length > 0 && (
        <>
          <h2>All recipe books</h2>
          <p className="small muted">Each book is one round of recipe updates. Past books stay here so you can see what changed and when.</p>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Book</th><th>Starts</th><th>From</th><th className="num">Recipes</th></tr></thead>
              <tbody>
                {others.map((b) => (
                  <tr key={b.id}>
                    <td><Link href={`${base}/books/${b.id}`}>{b.name}</Link>{b.status === "upcoming" && <span className="pill warn" style={{ marginLeft: 6 }}>Upcoming</span>}</td>
                    <td>{shortDate(b.effectiveFrom)}</td>
                    <td className="small">{BOOK_SOURCE_LABEL[b.source] ?? b.source}</td>
                    <td className="num">{b.recipes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {versionsWithoutBook > 0 && <p className="small"><Link href={`${base}/books/none`}>{versionsWithoutBook} recipe version{versionsWithoutBook === 1 ? "" : "s"} not in a book</Link></p>}

      <h2>Menu items and modifiers</h2>
      <p className="small muted">
        Link the items your POS sells to recipes for theoretical food cost, and set up modifiers. <Link href={`${base}/menu-items`}>Open menu items and modifiers →</Link>
      </p>

      {manage && (sets.length > 0 || admin) && (
        <>
          <h2>Franchise recipe sets</h2>
          <div className="card stack">
            <p className="small muted">
              Start from your brand&apos;s ingredients and recipes instead of typing them in. New recipes go into a recipe book, and adding a set never changes
              recipes you already have. It also links purchased products by distributor item number, so run it again after new invoices to link more products.
            </p>
            {sets.length === 0 && <span className="muted small">No recipe sets yet.</span>}
            {sets.map((t) => {
              const isSource = t.sourceOrganizationId === ctx.organizationId;
              const hasUpdates = !isSource && applied.has(t.key) && applied.get(t.key)! < t.version;
              return (
                <div key={t.id} className="stack">
                  <div className="row"><b>{t.name}</b>{hasUpdates && <span className="pill warn">New items available</span>}</div>
                  <span className="small muted">{t.ingredientCount} ingredients · {t.recipeCount} recipes · version {t.version}</span>
                  {hasUpdates && <span className="small">Ingredients or recipes were added to this set since you last added it. Recipes you wrote or changed stay as they are.</span>}
                  {t.recipeCount > 0 && <ApplyFranchiseSet locationId={locationId} setKey={t.key} name={t.name} hasRecipes={books.length > 0} hasUpdates={hasUpdates} />}
                  {admin && isSource && (
                    <>
                      <span className="small muted">
                        New ingredients and recipes you add here are shared with this set every week, for every store that uses it. Units, distributor item numbers and pack sizes go with them. Prices, vendor names, counts and notes do not.
                        {t.syncedAt && ` Last checked ${shortDate(businessDate(t.syncedAt, loc.timezone, loc.businessDayCutoff))}.`}
                      </span>
                      {t.syncNote && <span className="small" style={{ color: "var(--bad)" }}>{t.syncNote}</span>}
                      <ShareAdditions locationId={locationId} setKey={t.key} />
                    </>
                  )}
                </div>
              );
            })}
            {admin && (
              <details>
                <summary className="small">Upload or update a recipe set (platform admin)</summary>
                <p className="small muted">Upload the ingredient list first, then the recipe CSV. Uploading again replaces that file and bumps the version.</p>
                <Uploader endpoint={`/api/locations/${locationId}/franchise-templates`} accept=".csv" extraFields={{ key: "schlotzskys", name: "Schlotzsky's" }} label="Upload Schlotzsky's set files" />
              </details>
            )}
          </div>
        </>
      )}
      {manage && (
        <>
          <h2>Import recipes</h2>
          <Uploader endpoint={`/api/locations/${locationId}/recipes/import`} accept=".csv" label="Upload a recipe CSV" />
          <p className="small muted">
            The new versions go into a recipe book named after the file, so name it like “Schlotzskys Q4 updated.csv”.
            Columns: recipe, kind (menu or prep), effective_from, yield_quantity, yield_unit, item_type (ingredient or recipe), item, quantity, unit, usable_yield.
            Ingredients must already exist. Export first to see the format.
          </p>
        </>
      )}
    </div>
  );
}
