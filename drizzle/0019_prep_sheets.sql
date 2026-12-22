CREATE TABLE "prep_sheet_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"sheet_id" uuid NOT NULL,
	"node_key" text NOT NULL,
	"name" text NOT NULL,
	"group_name" text NOT NULL,
	"unit" text NOT NULL,
	"whole" boolean DEFAULT false NOT NULL,
	"need" numeric(16, 6) NOT NULL,
	"today_avg" numeric(16, 6),
	"tomorrow_avg" numeric(16, 6),
	"on_hand" numeric(16, 6),
	"to_make" numeric(16, 6),
	"made" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'counting' NOT NULL,
	"settings" jsonb NOT NULL,
	"today_days" smallint DEFAULT 0 NOT NULL,
	"tomorrow_days" smallint DEFAULT 0 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"counted_by" text,
	"counted_at" timestamp with time zone,
	"initials" text
);
--> statement-breakpoint
ALTER TABLE "prep_sheet_lines" ADD CONSTRAINT "prep_sheet_lines_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_sheet_lines" ADD CONSTRAINT "prep_sheet_lines_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_sheet_lines" ADD CONSTRAINT "prep_sheet_lines_sheet_id_prep_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."prep_sheets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_sheets" ADD CONSTRAINT "prep_sheets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_sheets" ADD CONSTRAINT "prep_sheets_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_sheets" ADD CONSTRAINT "prep_sheets_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_sheets" ADD CONSTRAINT "prep_sheets_counted_by_user_id_fk" FOREIGN KEY ("counted_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "prep_sheet_lines_sheet_node_uq" ON "prep_sheet_lines" USING btree ("sheet_id","node_key");--> statement-breakpoint
CREATE UNIQUE INDEX "prep_sheets_loc_date_uq" ON "prep_sheets" USING btree ("location_id","business_date");