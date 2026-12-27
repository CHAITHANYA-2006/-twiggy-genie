ALTER TABLE "carts" ADD COLUMN "active_constraints" jsonb;--> statement-breakpoint
ALTER TABLE "order_confirmations" ADD COLUMN "max_eta_minutes" integer;