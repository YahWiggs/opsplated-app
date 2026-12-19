-- Number of checks (orders) per sales period, for average check. Nullable: older imports and POS exports without it stay valid.
ALTER TABLE "sales_periods" ADD COLUMN IF NOT EXISTS "check_count" integer;--> statement-breakpoint
ALTER TABLE "sales_periods" ADD CONSTRAINT "sales_periods_check_count_nonneg" CHECK ("check_count" IS NULL OR "check_count" >= 0);
