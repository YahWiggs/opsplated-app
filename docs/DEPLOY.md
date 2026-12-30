# Deploying OpsPlated

Nothing goes to production without the owner's explicit approval.

## Recommended stack

| Piece | Suggested service | Notes |
|---|---|---|
| App | Vercel (or any Node 22 host) | `npm run build && npm start` |
| Database | Neon or Supabase Postgres | Needs the `btree_gist` extension (both have it). Use the pooled URL. |
| Files | Cloudflare R2, AWS S3 or Supabase Storage | `STORAGE_DRIVER=s3`; bucket must be private. Server-side encryption is requested on upload. |
| Jobs | Vercel Cron, every minute | `GET /api/jobs/run` with `Authorization: Bearer $CRON_SECRET`. Or run `npm run worker` on a long-lived host. |

Set every variable in `.env.example`. `BETTER_AUTH_URL` must be the public URL. Never set `ALLOW_LOCAL_STORAGE` in production.

## Releasing

1. Use a staging deployment with its own database and bucket first.
2. Run `npm run db:migrate` against staging, then smoke test.
3. Migrations are additive. Review any generated SQL before applying it to production; never apply a destructive migration without a backup and sign-off.
4. Promote the same build to production, then run the migration against production.

## Turning on billing

Billing is off, and every account is open, until `STRIPE_SECRET_KEY` is set. Do this in Stripe's test mode first, then repeat with live keys.

1. Run `npm run db:migrate`. Companies that already exist are marked free (`organization_billing.exempt`).
2. In Stripe, turn on [Managed Payments](https://dashboard.stripe.com/settings/managed-payments). Stripe is then the merchant of record and handles sales tax. Checkout fails without it.
3. On Stripe's [Webhooks](https://dashboard.stripe.com/webhooks) page, add a **Snapshot** event destination (not Thin) for `https://opsplated.com/api/stripe/webhook` with these events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`.
4. Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (the endpoint's signing secret) and `FOUNDER_CODE` on the deployment, then redeploy.

The app creates its Stripe product, prices and customer portal settings the first time they're needed. Prices live in `src/domain/billing.ts`; changing one there creates a new Stripe price for new customers and leaves current subscribers on the old one.

A failed payment keeps the account open for 14 days while Stripe retries the card. Accounts created while billing was off are asked to start a plan once it's on.

To make a company free: `update organization_billing set exempt = true where organization_id = '...'` (insert the row if it has none).

## Turning on password reset emails

The "Forgot your password?" link is hidden until `RESEND_API_KEY` is set.

1. In [Resend](https://resend.com/domains), add `opsplated.com` and copy the DNS records it shows to wherever the domain's DNS is managed. Wait until Resend shows the domain as verified.
2. Create an [API key](https://resend.com/api-keys) with **Sending access** only.
3. Set `RESEND_API_KEY` on the deployment, then redeploy. `EMAIL_FROM` is optional and defaults to `OpsPlated <noreply@opsplated.com>`.

Links go back to the address the person asked from, which must be listed in `BETTER_AUTH_TRUSTED_ORIGINS`.

## Turning on email alerts

Each store picks its alerts and who gets them in Settings. Nothing is sent until both of these are in place:

1. Password reset emails are on (above). Alerts use the same Resend key and sender.
2. Something calls `GET /api/jobs/run` with `Authorization: Bearer $CRON_SECRET` about every 5 minutes. Vercel Cron only runs on production deployments, so a site served from a preview deployment needs an outside timer. `npm run worker` does not send alerts.

Each store sends at most 4 alert emails a day to each of up to 3 people. All stores together stop at 50 in 24 hours, so password resets still go out on Resend's free plan (100 a day). Raise that with `EMAIL_ALERTS_DAILY_MAX` on a bigger plan.

## Weekly franchise set updates

A franchise recipe set can have a source store. Once a week, ingredients and recipes added in that store are added to the set, so new signups get them and stores already using the set see "New items available" on their Recipes page. Set the source once, in the database:

```sql
update franchise_templates set source_organization_id = '<organization id>' where key = '<set key>';
```

- The same timer as email alerts runs it: `GET /api/jobs/run` checks whether a week has passed, so any interval works.
- Only additions are shared. Changes to an item already in the set, and deletions, are not; upload the set files on the Recipes page for those. An item removed from the set but still active in the source store is added back at the next check.
- What is shared: names, categories, units and weights, recipe lines, and the distributor item number and pack size. Prices, vendor names, storage areas, counts and notes are not.
- A platform admin signed in to the source store can run it right away with "Share my new items now".

## Backups

- Enable the provider's point-in-time recovery (Neon and Supabase both offer it) with at least 7 days of history.
- Take a `pg_dump` before every production migration.
- Turn on bucket versioning so overwritten or deleted documents can be recovered.

## Rollback

- App: redeploy the previous build (Vercel "Promote" on the earlier deployment).
- Database: migrations only add tables, columns and constraints, so the previous build keeps working against the newer schema. If data must be restored, use point-in-time recovery to a new branch, verify, then switch `DATABASE_URL`.
- The posting ledger is append-only. Fix bad postings by reopening the invoice in the app (which writes reversals), not by editing rows.

## Current staging setup

| Piece | Where | Notes |
|---|---|---|
| Database | Neon project `opsplated-staging` (AWS us-east-1), database `opsplated` | All migrations applied. Synthetic data only. |
| Files | Neon object storage bucket `opsplated-staging-documents` (private) | S3-compatible; `S3_FORCE_PATH_STYLE=true`, `S3_SSE=off` (the bucket encrypts at rest). |
| App | Vercel project `opsplated-staging` (team `wiggs`), linked to this repo | Preview deployments only. Every variable is scoped to Preview. Production builds are skipped by the project's "Ignored Build Step" (`VERCEL_ENV=production` exits 0). Vercel Authentication protects all deployments. |

`BETTER_AUTH_URL` is set per branch, because Better Auth needs the exact public URL. A new branch that should be testable needs its own value, such as `https://opsplated-staging-git-<branch>-wiggs.vercel.app`.

Secrets (database password, auth secret, storage keys, cron secret) live only in Vercel's encrypted environment settings. Rotate them in Neon and Vercel, never in this repo.

Before any production launch: create a separate production Neon project and bucket, create production variables, remove the ignored-build-step guard, and get the owner's sign-off.
