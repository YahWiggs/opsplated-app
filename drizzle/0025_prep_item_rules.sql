CREATE TABLE "prep_item_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"node_key" text NOT NULL,
	"cover_until" text,
	"cover_share" numeric(5, 2),
	"pack_quantity" numeric(16, 6),
	"pack_unit" text,
	"pack_label" text,
	"max_need" numeric(16, 6),
	"fixed_need" numeric(16, 6),
	"shelf_life_hours" smallint,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "prep_item_rules" ADD CONSTRAINT "prep_item_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_item_rules" ADD CONSTRAINT "prep_item_rules_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_item_rules" ADD CONSTRAINT "prep_item_rules_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "prep_item_rules_loc_node_uq" ON "prep_item_rules" USING btree ("location_id","node_key");