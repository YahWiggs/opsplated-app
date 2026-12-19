ALTER TYPE "public"."invoice_status" ADD VALUE 'deleted';--> statement-breakpoint
DROP INDEX "documents_loc_kind_hash_uq";--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "documents_loc_kind_hash_uq" ON "documents" USING btree ("location_id","kind","sha256") WHERE "documents"."deleted_at" is null;