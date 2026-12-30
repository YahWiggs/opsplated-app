ALTER TABLE "locations" ADD COLUMN "no_overtime_rate" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "labor_entries" ADD COLUMN "overtime_premium" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "labor_entries" ADD COLUMN "premium_removed" boolean DEFAULT false NOT NULL;