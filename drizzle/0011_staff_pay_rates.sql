ALTER TABLE "labor_entries" ADD COLUMN IF NOT EXISTS "pay_from_rate" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_members" ADD COLUMN IF NOT EXISTS "hourly_rate" numeric(14, 4);
