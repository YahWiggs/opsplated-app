ALTER TABLE "kitchen_settings" ADD COLUMN "prep_count_at" text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE "kitchen_settings" ADD COLUMN "prep_cover_until" text DEFAULT '14:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "kitchen_settings" ADD COLUMN "prep_cover_share" smallint DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE "kitchen_settings" ADD COLUMN "prep_cushion_pct" smallint DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "prep_items" ADD COLUMN "ingredient_id" uuid;--> statement-breakpoint
ALTER TABLE "prep_items" ADD COLUMN "recipe_id" uuid;--> statement-breakpoint
ALTER TABLE "prep_items" ADD COLUMN "menu_item_id" uuid;--> statement-breakpoint
ALTER TABLE "prep_items" ADD COLUMN "per_unit_quantity" numeric(16, 6);--> statement-breakpoint
ALTER TABLE "prep_items" ADD COLUMN "per_unit_unit" text;--> statement-breakpoint
ALTER TABLE "prep_items" ADD CONSTRAINT "prep_items_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_items" ADD CONSTRAINT "prep_items_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_items" ADD CONSTRAINT "prep_items_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE set null ON UPDATE no action;