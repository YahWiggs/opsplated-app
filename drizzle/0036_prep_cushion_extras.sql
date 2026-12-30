CREATE TABLE "prep_extras" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"node_key" text NOT NULL,
	"quantity" numeric(16, 6) NOT NULL,
	"note" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "prep_item_rules" ADD COLUMN "cushion_pct" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "prep_extras" ADD CONSTRAINT "prep_extras_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_extras" ADD CONSTRAINT "prep_extras_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_extras" ADD CONSTRAINT "prep_extras_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prep_extras_loc_date_idx" ON "prep_extras" USING btree ("location_id","business_date");