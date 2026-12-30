ALTER TABLE "temp_checkpoints" ADD COLUMN "station" text;--> statement-breakpoint
ALTER TABLE "temp_checkpoints" ADD COLUMN "instructions" text;--> statement-breakpoint
ALTER TABLE "temp_readings" ADD COLUMN "round" smallint;