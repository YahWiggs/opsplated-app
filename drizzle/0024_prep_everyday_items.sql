ALTER TABLE "kitchen_settings" ADD COLUMN "prep_default" text[];--> statement-breakpoint
ALTER TABLE "prep_sheet_lines" ADD COLUMN "added" boolean DEFAULT false NOT NULL;