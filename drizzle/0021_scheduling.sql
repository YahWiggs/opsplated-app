CREATE TABLE "schedule_day_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"note_date" date NOT NULL,
	"kind" text DEFAULT 'note' NOT NULL,
	"title" text NOT NULL,
	"details" text,
	"at_time" text,
	"headcount" integer,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "schedule_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"positions" jsonb,
	"presets" jsonb,
	"labor_target_pct" numeric(5, 2),
	"overtime_after" numeric(5, 2) DEFAULT '40' NOT NULL,
	"day_start" text DEFAULT '06:00' NOT NULL,
	"day_end" text DEFAULT '23:00' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "schedule_weeks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"week_start" date NOT NULL,
	"published_at" timestamp with time zone,
	"published_by" text,
	"changed_at" timestamp with time zone,
	"note" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "schedule_shifts" ALTER COLUMN "employee_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_members" ADD COLUMN "jobs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_members" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "staff_members" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "staff_members" ADD COLUMN "hire_date" date;--> statement-breakpoint
ALTER TABLE "staff_members" ADD COLUMN "min_hours_week" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "staff_members" ADD COLUMN "max_hours_week" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "staff_members" ADD COLUMN "max_days_week" integer;--> statement-breakpoint
ALTER TABLE "staff_members" ADD COLUMN "notes" text;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD COLUMN "from_time" text;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD COLUMN "to_time" text;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD COLUMN "shift_id" uuid;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD COLUMN "cover_name" text;--> statement-breakpoint
ALTER TABLE "schedule_day_notes" ADD CONSTRAINT "schedule_day_notes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_day_notes" ADD CONSTRAINT "schedule_day_notes_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_day_notes" ADD CONSTRAINT "schedule_day_notes_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_settings" ADD CONSTRAINT "schedule_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_settings" ADD CONSTRAINT "schedule_settings_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_weeks" ADD CONSTRAINT "schedule_weeks_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_weeks" ADD CONSTRAINT "schedule_weeks_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_weeks" ADD CONSTRAINT "schedule_weeks_published_by_user_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "schedule_day_notes_loc_date_idx" ON "schedule_day_notes" USING btree ("location_id","note_date");--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_settings_loc_uq" ON "schedule_settings" USING btree ("location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_weeks_loc_week_uq" ON "schedule_weeks" USING btree ("location_id","week_start");