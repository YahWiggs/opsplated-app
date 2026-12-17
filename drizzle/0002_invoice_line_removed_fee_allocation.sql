ALTER TABLE "invoice_lines" ADD COLUMN "removed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "fee_allocation" text DEFAULT 'separate' NOT NULL;