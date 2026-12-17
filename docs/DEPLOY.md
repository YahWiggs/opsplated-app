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
