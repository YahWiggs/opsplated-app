# OpsPlated app

Restaurant back-office SaaS: invoice processing, sales reporting and purchasing cost tracking (phase P1 of the OpsPlated 2.0 spec). Inventory, recipes and food cost (P2) come next.

## What works today

- **Accounts:** email/password sign-up and sign-in, optional TOTP two-factor, database-backed rate limits.
- **Organizations and locations:** onboarding creates an org with an owner, location settings (timezone, week start, business-day cutoff, food target, COGS categories, reconcile tolerance, fee allocation).
- **Roles:** owner, manager, shift lead, employee, viewer. Every query is scoped to the location server-side; other tenants get a 404.
- **Invoices:** upload CSV/XLSX/PDF/photo (camera capture on mobile). CSV/XLSX are read automatically. PDFs and photos are read by Claude when `ANTHROPIC_API_KEY` is set, otherwise entered by hand. Review screen with live arithmetic checks, confidence flags, exact-file and same-invoice-number duplicate detection, approve and post, reopen with reversals.
- **Ledger:** postings are append-only (DB trigger), idempotent, and money uses decimal math throughout.
- **Sales:** import a CSV/XLSX summary (template provided) or enter manually. Daily and weekly reports stay at their own granularity; overlaps are detected and blocked by a database constraint unless a manager replaces them.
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

## Deploying

See [docs/DEPLOY.md](docs/DEPLOY.md) for hosting, cron, backups and rollback.

## Known gaps

See [docs/KNOWN_GAPS.md](docs/KNOWN_GAPS.md).
