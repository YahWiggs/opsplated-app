-- P2 guards. All additive.
ALTER TABLE "vendor_products" ADD CONSTRAINT "vendor_products_ingredient_fk"
  FOREIGN KEY ("ingredient_id") REFERENCES "ingredients"("id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vendor_products_ingredient_idx" ON "vendor_products" ("ingredient_id");
--> statement-breakpoint
-- Generic immutability guard for ledger-style tables.
CREATE OR REPLACE FUNCTION opsplated_block_immutable_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable; record a correction instead', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER inventory_movements_immutable
  BEFORE UPDATE OR DELETE ON "inventory_movements"
  FOR EACH ROW EXECUTE FUNCTION opsplated_block_immutable_change();
--> statement-breakpoint
CREATE TRIGGER recipe_versions_immutable
  BEFORE UPDATE OR DELETE ON "recipe_versions"
  FOR EACH ROW EXECUTE FUNCTION opsplated_block_immutable_change();
--> statement-breakpoint
CREATE TRIGGER recipe_lines_immutable
  BEFORE UPDATE OR DELETE ON "recipe_lines"
  FOR EACH ROW EXECUTE FUNCTION opsplated_block_immutable_change();
--> statement-breakpoint
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_one_source"
  CHECK (("ingredient_id" IS NULL) <> ("sub_recipe_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_trim_range"
  CHECK ("trim_yield" > 0 AND "trim_yield" <= 1);
--> statement-breakpoint
ALTER TABLE "recipe_versions" ADD CONSTRAINT "recipe_versions_yield_positive" CHECK ("yield_quantity" > 0);
--> statement-breakpoint
ALTER TABLE "pos_aliases" ADD CONSTRAINT "pos_aliases_one_target"
  CHECK ((("menu_item_id" IS NOT NULL)::int + ("modifier_id" IS NOT NULL)::int + ("ignored")::int) = 1);
--> statement-breakpoint
-- Lines of an approved or voided count can no longer change.
CREATE OR REPLACE FUNCTION opsplated_block_closed_count_line() RETURNS trigger AS $$
DECLARE s text;
BEGIN
  SELECT status INTO s FROM count_sessions WHERE id = COALESCE(OLD.session_id, NEW.session_id);
  IF s IS NOT NULL AND s <> 'draft' AND current_setting('opsplated.count_approval', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'count_lines of a % count are immutable', s;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER count_lines_closed
  BEFORE INSERT OR UPDATE OR DELETE ON "count_lines"
  FOR EACH ROW EXECUTE FUNCTION opsplated_block_closed_count_line();
--> statement-breakpoint
ALTER TABLE "item_sales_imports" ADD CONSTRAINT "item_sales_imports_no_overlap"
  EXCLUDE USING gist ("location_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&)
  WHERE ("active");
--> statement-breakpoint
ALTER TABLE "item_sales_imports" ADD CONSTRAINT "item_sales_imports_valid_range" CHECK ("end_date" >= "start_date");
