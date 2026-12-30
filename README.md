# OpsPlated app

Restaurant back-office SaaS: invoice processing, sales reporting, inventory counts, recipes and food cost (phases P1 and P2 of the OpsPlated 2.0 spec).

## What works today

- **Accounts:** email/password sign-up and sign-in, password reset by email, optional TOTP two-factor, database-backed rate limits.
- **Organizations and locations:** onboarding creates an org with an owner, location settings (timezone, week start, business-day cutoff, food target, COGS categories, reconcile tolerance, fee allocation).
- **Team logins and permissions:** the owner who signs up sees everything. On the Team page owners add logins for managers, shift leads, team members and accountants, pick their locations, and give them a temporary password (they choose their own on first sign-in). Owners set a checklist per role ("What each role can see") covering sales and reports, invoices, labor and tips, inventory, each kitchen tab, settings and team management, and can give one person their own checklist. Managers can be allowed to add people below manager, but only with access they have themselves. A person can also be assigned their own cleaning and stocking checklists, from their employee page in the schedule or their Team page; anyone with none assigned sees every list and picks by shift and position. Owners can press View as on the Team page to see the app exactly as someone else does; that view is look-only and covers only the owner's own locations. Menus, pages, server actions and API routes all check the same permissions; every query is scoped to the location server-side and other tenants get a 404.
- **Billing:** Stripe subscriptions per location ($79 a month or $790 a year, 14-day trial, $49 founder price with a code). Accounts lock without a trial or paid plan, checked on every page, action and API call; their data is kept. Owners manage cards, receipts and cancellation on Stripe's hosted page. Off until `STRIPE_SECRET_KEY` is set.
- **Invoices:** upload CSV/XLSX/PDF/photo (camera capture on mobile). CSV/XLSX are read automatically. PDFs and photos are read by Claude when `ANTHROPIC_API_KEY` is set, otherwise entered by hand. Review screen with live arithmetic checks, confidence flags, exact-file and same-invoice-number duplicate detection, approve and post, reopen with reversals.
- **Ledger:** postings are append-only (DB trigger), idempotent, and money uses decimal math throughout.
- **Sales:** import a CSV/XLSX summary (template provided) or enter manually. Daily and weekly reports stay at their own granularity; overlaps are detected and blocked by a database constraint unless a manager replaces them.
- **Ingredients and units:** every ingredient is stored in grams, millilitres or each, shown in lb, gal, etc. Weight and volume convert only with an ingredient density; counts convert to weight only with a weight per each. Custom units (case, bunch, #10 can) per ingredient.
- **Receiving:** link invoice products to ingredients with the vendor pack size ("2/6 LB", "4/1 gal", "50#"), or mark them catch weight. Posted invoices add to an append-only stock ledger; linking later back-posts past deliveries, re-linking reverses and re-posts, reopening an invoice reverses its stock.
- **Counts:** opening, full and spot counts by storage area, with full cases plus loose amounts, container tare, explicit zero vs. not counted, drafts saved on the device when offline, and concurrent counting. Approval snapshots each line's cost (moving average from deliveries, else last invoice price, else a manager-entered cost). Full counts are marked complete only when every in-scope item is counted and costed. Spot counts never count as a full inventory.
- **Recipes:** versioned by start date (saved versions never change), batch yield, prep sub-recipes with cycle protection, usable-yield trim, modifiers, CSV import and export. Recipes are exploded into raw ingredients so prep items are never counted twice.
- **Item sales (product mix):** CSV/XLSX import by day, POS name linking to menu items, modifiers or "not food", prepared voids, overlap protection.
- **Food cost:** between two complete full counts: actual food cost (beginning + purchases − ending ÷ food sales), theoretical cost from recipes with coverage, the gap in points, and the purchasing ratio for comparison. Anything incomplete is suppressed or labelled partial with the reason.
- **Labor:** upload time-card or payroll exports (CSV/XLSX). Common column names are matched (Employee, Date, Hours or Clock In/Out, Rate, Gross Pay, Employer Taxes); total and subtotal rows are skipped; payroll summaries take the pay period from the file header or the upload form. Files are reviewed, then approved; overlapping approved labor must be replaced, never added twice. Labor % uses approved sales inside the same dates and is flagged partial when days are missing. Labor target % in Settings. An employee can be on salary (per year or week) instead of an hourly rate: the schedule then costs their weekly salary whatever their hours, and labor files cost their salary for the file's dates in place of the pay in the file. Switching back to hourly restores the file's pay. Turning on "No overtime rate" in Settings costs overtime hours at the regular rate on the schedule and in all labor files, including ones already imported; turning it off restores the original pay. "Payroll tax %" in Settings is added to scheduled and imported labor cost; a file that has its own employer taxes keeps them.
- **Auto-fill:** Schedule > Staffing holds how many people each position needs per shift and weekday (typed in, or counted up from a past week). Auto-fill on the week board drafts an unposted week from those needs or from a past week. It only picks people who work the position, are available, have no approved or requested time off, aren't already working that day, and stay inside their own limits and under overtime; it meets minimum hours first, then evens out hours. Shifts nobody fits stay open with the reason. Shifts already entered never move, closed and past days are skipped, and the cost is checked against the labor target. "Undo auto-fill" removes only what it added and nobody has edited.
- **Shift swaps:** on Schedule > Requests (or "Swap" on one of their own shifts) an employee gives a shift to a teammate, trades it for one of theirs, or offers it to the team. The teammate says yes or no from their own login, then a manager approves it and the schedule updates. Schedule > Setup can turn manager approval off per store; swaps that cause overtime, a clash or time-off conflict, leave a shift uncovered, or name someone without a login still go to a manager. A login is whoever a manager links it to on Schedule > Employees, so names don't have to match; without a link, names are compared. Schedule > Setup can also limit scheduling to employees linked to a login: nobody else can be given a shift by hand, by auto-fill, by copying a week or in a swap, and shifts already on the schedule stay.
- **Closed days:** store hours, yearly holidays and one-off closed dates in Settings. A closed day is forecast at $0 (unless someone types an estimate), needs no prep, and isn't reported as missing sales, labor, temp checks or checklists. Prep carries over a single closed day to the next open day.
- **Email alerts:** each store can email up to 3 people about missed temp checks, late checklists and a week scheduled over its labor target. Off by default. See docs/DEPLOY.md.
- **Tips:** in-store splits for a day or range (by hours from approved labor, evenly, or by hand) prefilled with tips from sales, and catering splits among only the staff on that order. Shares are whole cents that add up exactly. Per-person totals, paid/unpaid tracking, and a staff roster filled from labor files.
- **Reports:** weekly purchasing vs. sales ratio (never labeled food cost), rolling 4/8/12-week ratios (sum over sum), spend by category and vendor, missing-sales and pending-invoice flags, CSV export with formula-injection protection.

## Local setup

Requirements: Node 22+, PostgreSQL 14+ with `btree_gist` available.

```bash
cp .env.example .env.local        # fill in DATABASE_URL, BETTER_AUTH_SECRET, CRON_SECRET
npm install
npm run db:migrate
npm run dev                       # http://localhost:3000
npm run worker                    # optional: background job worker
```

## Tests

```bash
npm run typecheck
npm run test:unit                 # pure calculation tests, incl. spec worked examples
npm run test:integration          # needs Postgres; uses a throwaway opsplated_test database
node tests/e2e/smoke.mjs          # browser smoke test against a running build (needs Chrome)
```

Fixtures are synthetic only (`tests/fixtures`). Do not add real customer documents.

## Manager quick-start

See [docs/QUICKSTART.md](docs/QUICKSTART.md).

## Deploying

See [docs/DEPLOY.md](docs/DEPLOY.md) for hosting, cron, backups and rollback.

## Known gaps

See [docs/KNOWN_GAPS.md](docs/KNOWN_GAPS.md).
