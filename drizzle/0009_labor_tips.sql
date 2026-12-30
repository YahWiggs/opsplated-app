CREATE TYPE "public"."tip_pool_kind" AS ENUM('in_store', 'catering');--> statement-breakpoint
CREATE TYPE "public"."tip_pool_status" AS ENUM('open', 'paid');--> statement-breakpoint
CREATE TYPE "public"."tip_split_method" AS ENUM('hours', 'even', 'custom');--> statement-breakpoint
ALTER TYPE "public"."document_kind" ADD VALUE IF NOT EXISTS 'labor';--> statement-breakpoint
CREATE TABLE "labor_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"staff_id" uuid,
	"employee_name" text NOT NULL,
	"job_title" text,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"regular_hours" numeric(10, 4) DEFAULT '0' NOT NULL,
	"overtime_hours" numeric(10, 4) DEFAULT '0' NOT NULL,
	"hourly_rate" numeric(14, 4),
	"total_pay" numeric(14, 4),
	"employer_taxes" numeric(14, 4) DEFAULT '0' NOT NULL,
	"source_row" integer,
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "labor_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"document_id" uuid,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"status" "sales_report_status" DEFAULT 'needs_review' NOT NULL,
	"replaced_by_id" uuid,
	"total_hours" numeric(10, 4) DEFAULT '0' NOT NULL,
	"total_pay" numeric(14, 4) DEFAULT '0' NOT NULL,
	"employer_taxes" numeric(14, 4) DEFAULT '0' NOT NULL,
	"warnings" jsonb,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "labor_reports_valid_range" CHECK ("labor_reports"."end_date" >= "labor_reports"."start_date")
);
--> statement-breakpoint
CREATE TABLE "staff_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"job_title" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tip_pools" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"kind" "tip_pool_kind" NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"label" text,
	"total_tips" numeric(14, 4) NOT NULL,
	"method" "tip_split_method" NOT NULL,
	"status" "tip_pool_status" DEFAULT 'open' NOT NULL,
	"notes" text,
	"paid_at" timestamp with time zone,
	"paid_by" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tip_pools_valid_range" CHECK ("tip_pools"."end_date" >= "tip_pools"."start_date"),
	CONSTRAINT "tip_pools_nonnegative" CHECK ("tip_pools"."total_tips" >= 0)
);
--> statement-breakpoint
CREATE TABLE "tip_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"pool_id" uuid NOT NULL,
	"staff_id" uuid NOT NULL,
	"hours" numeric(10, 4),
	"amount" numeric(14, 4) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "labor_entries" ADD CONSTRAINT "labor_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labor_entries" ADD CONSTRAINT "labor_entries_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labor_entries" ADD CONSTRAINT "labor_entries_report_id_labor_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."labor_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labor_entries" ADD CONSTRAINT "labor_entries_staff_id_staff_members_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labor_reports" ADD CONSTRAINT "labor_reports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labor_reports" ADD CONSTRAINT "labor_reports_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labor_reports" ADD CONSTRAINT "labor_reports_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labor_reports" ADD CONSTRAINT "labor_reports_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labor_reports" ADD CONSTRAINT "labor_reports_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_members" ADD CONSTRAINT "staff_members_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_members" ADD CONSTRAINT "staff_members_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_pools" ADD CONSTRAINT "tip_pools_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_pools" ADD CONSTRAINT "tip_pools_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_pools" ADD CONSTRAINT "tip_pools_paid_by_user_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_pools" ADD CONSTRAINT "tip_pools_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_shares" ADD CONSTRAINT "tip_shares_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_shares" ADD CONSTRAINT "tip_shares_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_shares" ADD CONSTRAINT "tip_shares_pool_id_tip_pools_id_fk" FOREIGN KEY ("pool_id") REFERENCES "public"."tip_pools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_shares" ADD CONSTRAINT "tip_shares_staff_id_staff_members_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "labor_entries_report_idx" ON "labor_entries" USING btree ("report_id");--> statement-breakpoint
CREATE INDEX "labor_entries_loc_dates_idx" ON "labor_entries" USING btree ("location_id","start_date");--> statement-breakpoint
CREATE INDEX "labor_reports_loc_dates_idx" ON "labor_reports" USING btree ("location_id","start_date","end_date");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_members_loc_name_uq" ON "staff_members" USING btree ("location_id",lower("name"));--> statement-breakpoint
CREATE INDEX "tip_pools_loc_dates_idx" ON "tip_pools" USING btree ("location_id","start_date");--> statement-breakpoint
CREATE UNIQUE INDEX "tip_shares_pool_staff_uq" ON "tip_shares" USING btree ("pool_id","staff_id");--> statement-breakpoint
CREATE INDEX "tip_shares_staff_idx" ON "tip_shares" USING btree ("staff_id");