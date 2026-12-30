ALTER TABLE "employee_requests" ADD COLUMN "cover_status" text;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD COLUMN "cover_answered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD COLUMN "trade_shift_id" uuid;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD COLUMN "trade_date" date;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD COLUMN "trade_from_time" text;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD COLUMN "trade_to_time" text;--> statement-breakpoint
ALTER TABLE "schedule_settings" ADD COLUMN "swap_needs_approval" boolean DEFAULT true NOT NULL;