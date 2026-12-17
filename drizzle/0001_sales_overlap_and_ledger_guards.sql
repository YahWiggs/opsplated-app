-- Sales periods for one location may never overlap while active.
-- This backs up the application check and blocks races between two uploads.
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
ALTER TABLE "sales_periods" ADD CONSTRAINT "sales_periods_no_overlap"
  EXCLUDE USING gist ("location_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&)
  WHERE ("active");
--> statement-breakpoint
ALTER TABLE "sales_periods" ADD CONSTRAINT "sales_periods_valid_range"
  CHECK ("end_date" >= "start_date" AND (("granularity" = 'daily' AND "end_date" = "start_date") OR ("granularity" = 'weekly' AND "end_date" = "start_date" + 6)));
--> statement-breakpoint
-- Posted purchase ledger rows are immutable. Corrections are reversal rows.
CREATE OR REPLACE FUNCTION opsplated_block_ledger_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'purchase_postings rows are immutable; post a reversal instead';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER purchase_postings_immutable
  BEFORE UPDATE OR DELETE ON "purchase_postings"
  FOR EACH ROW EXECUTE FUNCTION opsplated_block_ledger_change();
