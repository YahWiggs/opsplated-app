ALTER TABLE "labor_entries" ADD COLUMN "pay_from_salary" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "labor_entries" ADD COLUMN "file_pay" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "staff_members" ADD COLUMN "salary_amount" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "staff_members" ADD COLUMN "salary_period" text DEFAULT 'year' NOT NULL;