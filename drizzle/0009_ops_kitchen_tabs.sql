CREATE TYPE "public"."budget_category" AS ENUM('repair', 'replacement', 'upgrade', 'remodel', 'new_equipment', 'uniforms_supplies', 'other');--> statement-breakpoint
CREATE TYPE "public"."budget_priority" AS ENUM('urgent', 'soon', 'later');--> statement-breakpoint
CREATE TYPE "public"."budget_status" AS ENUM('planned', 'approved', 'purchased', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."employee_request_kind" AS ENUM('time_off', 'shift_swap', 'availability', 'other');--> statement-breakpoint
CREATE TYPE "public"."employee_request_status" AS ENUM('pending', 'approved', 'denied', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."temp_check_kind" AS ENUM('cold_hold', 'freezer', 'hot_hold', 'cooking', 'receiving', 'other');--> statement-breakpoint
CREATE TYPE "public"."waste_reason" AS ENUM('expired', 'spoiled', 'dropped', 'overcooked', 'prep_error', 'customer_return', 'other');--> statement-breakpoint
CREATE TABLE "budget_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"title" text NOT NULL,
	"category" "budget_category" NOT NULL,
	"priority" "budget_priority" DEFAULT 'soon' NOT NULL,
	"status" "budget_status" DEFAULT 'planned' NOT NULL,
	"estimated_cost" numeric(14, 4),
	"target_date" date,
	"actual_cost" numeric(14, 4),
	"purchased_on" date,
	"vendor" text,
	"notes" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employee_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"employee_name" text NOT NULL,
	"staff_member_id" uuid,
	"kind" "employee_request_kind" NOT NULL,
	"start_date" date,
	"end_date" date,
	"details" text,
	"status" "employee_request_status" DEFAULT 'pending' NOT NULL,
	"response" text,
	"submitted_by" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"prep_item_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"par" numeric(16, 6) NOT NULL,
	"on_hand" numeric(16, 6),
	"prepped" numeric(16, 6),
	"done" boolean DEFAULT false NOT NULL,
	"initials" text,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"unit" text NOT NULL,
	"station" text,
	"pars" numeric(16, 6)[] NOT NULL,
	"shelf_life_days" smallint,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "schedule_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"employee_name" text NOT NULL,
	"staff_member_id" uuid,
	"position" text,
	"shift_date" date NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"break_minutes" smallint DEFAULT 0 NOT NULL,
	"notes" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "temp_checkpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" "temp_check_kind" NOT NULL,
	"min_f" numeric(6, 1),
	"max_f" numeric(6, 1),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "temp_readings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"checkpoint_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	"temp_f" numeric(6, 1) NOT NULL,
	"min_f" numeric(6, 1),
	"max_f" numeric(6, 1),
	"in_range" boolean NOT NULL,
	"corrective_action" text,
	"initials" text,
	"logged_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "waste_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"item" text NOT NULL,
	"quantity" numeric(16, 6) NOT NULL,
	"unit" text NOT NULL,
	"reason" "waste_reason" NOT NULL,
	"estimated_cost" numeric(14, 4),
	"notes" text,
	"logged_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "budget_items" ADD CONSTRAINT "budget_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_items" ADD CONSTRAINT "budget_items_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_items" ADD CONSTRAINT "budget_items_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD CONSTRAINT "employee_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD CONSTRAINT "employee_requests_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD CONSTRAINT "employee_requests_submitted_by_user_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_requests" ADD CONSTRAINT "employee_requests_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_entries" ADD CONSTRAINT "prep_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_entries" ADD CONSTRAINT "prep_entries_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_entries" ADD CONSTRAINT "prep_entries_prep_item_id_prep_items_id_fk" FOREIGN KEY ("prep_item_id") REFERENCES "public"."prep_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_entries" ADD CONSTRAINT "prep_entries_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_items" ADD CONSTRAINT "prep_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_items" ADD CONSTRAINT "prep_items_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_shifts" ADD CONSTRAINT "schedule_shifts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_shifts" ADD CONSTRAINT "schedule_shifts_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_shifts" ADD CONSTRAINT "schedule_shifts_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temp_checkpoints" ADD CONSTRAINT "temp_checkpoints_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temp_checkpoints" ADD CONSTRAINT "temp_checkpoints_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temp_readings" ADD CONSTRAINT "temp_readings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temp_readings" ADD CONSTRAINT "temp_readings_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temp_readings" ADD CONSTRAINT "temp_readings_checkpoint_id_temp_checkpoints_id_fk" FOREIGN KEY ("checkpoint_id") REFERENCES "public"."temp_checkpoints"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temp_readings" ADD CONSTRAINT "temp_readings_logged_by_user_id_fk" FOREIGN KEY ("logged_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waste_entries" ADD CONSTRAINT "waste_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waste_entries" ADD CONSTRAINT "waste_entries_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waste_entries" ADD CONSTRAINT "waste_entries_logged_by_user_id_fk" FOREIGN KEY ("logged_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "budget_items_loc_status_idx" ON "budget_items" USING btree ("location_id","status");--> statement-breakpoint
CREATE INDEX "employee_requests_loc_status_idx" ON "employee_requests" USING btree ("location_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "prep_entries_item_date_uq" ON "prep_entries" USING btree ("prep_item_id","business_date");--> statement-breakpoint
CREATE INDEX "prep_items_loc_idx" ON "prep_items" USING btree ("location_id");--> statement-breakpoint
CREATE INDEX "schedule_shifts_loc_date_idx" ON "schedule_shifts" USING btree ("location_id","shift_date");--> statement-breakpoint
CREATE INDEX "temp_checkpoints_loc_idx" ON "temp_checkpoints" USING btree ("location_id");--> statement-breakpoint
CREATE INDEX "temp_readings_loc_date_idx" ON "temp_readings" USING btree ("location_id","business_date");--> statement-breakpoint
CREATE INDEX "waste_entries_loc_date_idx" ON "waste_entries" USING btree ("location_id","business_date");