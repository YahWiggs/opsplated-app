ALTER TYPE "public"."sales_granularity" ADD VALUE IF NOT EXISTS 'period';--> statement-breakpoint
-- Multi-day POS periods (e.g. QU's 15-day Summary Report) are 2 to 31 days and never split into days.
-- The text cast keeps this safe in the same transaction as ADD VALUE.
ALTER TABLE "sales_periods" DROP CONSTRAINT IF EXISTS "sales_periods_valid_range";--> statement-breakpoint
ALTER TABLE "sales_periods" ADD CONSTRAINT "sales_periods_valid_range"
  CHECK ("end_date" >= "start_date" AND (
    ("granularity"::text = 'daily' AND "end_date" = "start_date")
    OR ("granularity"::text = 'weekly' AND "end_date" = "start_date" + 6)
    OR ("granularity"::text = 'period' AND "end_date" > "start_date" AND "end_date" <= "start_date" + 30)
  ));
