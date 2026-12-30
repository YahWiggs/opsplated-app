CREATE TABLE "email_alert_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"alert_key" text NOT NULL,
	"business_date" date NOT NULL,
	"sent_on" date NOT NULL,
	"batch_id" uuid NOT NULL,
	"emails" integer NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "payroll_tax_percent" numeric(5, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "store_hours" jsonb;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "closed_holidays" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "closed_dates" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "email_alerts" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "email_alert_users" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "email_alert_log" ADD CONSTRAINT "email_alert_log_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_alert_log" ADD CONSTRAINT "email_alert_log_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_alert_log_loc_date_key_uq" ON "email_alert_log" USING btree ("location_id","business_date","alert_key");--> statement-breakpoint
CREATE INDEX "email_alert_log_sent_idx" ON "email_alert_log" USING btree ("sent_at");