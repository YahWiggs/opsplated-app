CREATE TABLE "recipe_books" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"source" text NOT NULL,
	"effective_from" date NOT NULL,
	"notes" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "franchise_templates" ADD COLUMN "recipe_count" integer;--> statement-breakpoint
ALTER TABLE "recipe_versions" ADD COLUMN "book_id" uuid;--> statement-breakpoint
ALTER TABLE "recipe_books" ADD CONSTRAINT "recipe_books_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_books" ADD CONSTRAINT "recipe_books_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recipe_books_org_from_idx" ON "recipe_books" USING btree ("organization_id","effective_from");--> statement-breakpoint
ALTER TABLE "recipe_versions" ADD CONSTRAINT "recipe_versions_book_id_recipe_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."recipe_books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recipe_versions_book_idx" ON "recipe_versions" USING btree ("book_id");--> statement-breakpoint
-- Put recipes saved before books existed into one book per start date, so every store opens
-- the tab to a book instead of an empty list. Owners can rename these.
INSERT INTO "recipe_books" ("organization_id", "name", "source", "effective_from", "created_at")
SELECT "organization_id", 'Recipes starting ' || to_char("effective_from", 'Mon FMDD, YYYY'), 'existing', "effective_from", min("created_at")
FROM "recipe_versions"
GROUP BY "organization_id", "effective_from";--> statement-breakpoint
-- Versions stay immutable; the guard is lifted only for this one-time filing into books.
ALTER TABLE "recipe_versions" DISABLE TRIGGER "recipe_versions_immutable";--> statement-breakpoint
UPDATE "recipe_versions" v SET "book_id" = b."id"
FROM "recipe_books" b
WHERE b."organization_id" = v."organization_id" AND b."effective_from" = v."effective_from" AND b."source" = 'existing';--> statement-breakpoint
ALTER TABLE "recipe_versions" ENABLE TRIGGER "recipe_versions_immutable";
