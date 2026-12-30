ALTER TABLE "schedule_settings" ADD COLUMN "staffing_needs" jsonb;--> statement-breakpoint
ALTER TABLE "schedule_shifts" ADD COLUMN "auto_filled" boolean DEFAULT false NOT NULL;