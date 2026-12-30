ALTER TABLE "franchise_templates" ADD COLUMN "source_organization_id" uuid;--> statement-breakpoint
ALTER TABLE "franchise_templates" ADD COLUMN "synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "franchise_templates" ADD COLUMN "sync_note" text;--> statement-breakpoint
ALTER TABLE "franchise_templates" ADD CONSTRAINT "franchise_templates_source_organization_id_organizations_id_fk" FOREIGN KEY ("source_organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;