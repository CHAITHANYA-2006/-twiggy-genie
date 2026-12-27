CREATE TYPE "public"."group_order_status" AS ENUM('open', 'locked', 'checked_out', 'cancelled', 'expired');--> statement-breakpoint
CREATE TABLE "group_order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_order_id" uuid NOT NULL,
	"participant_id" uuid NOT NULL,
	"dish_id" text NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price_paise" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_items_qty_positive_check" CHECK ("group_order_items"."quantity" > 0),
	CONSTRAINT "group_items_price_positive_check" CHECK ("group_order_items"."unit_price_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "group_order_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_order_id" uuid NOT NULL,
	"user_id" uuid,
	"display_name" text NOT NULL,
	"diet" "diet" DEFAULT 'veg' NOT NULL,
	"allergens" text[] DEFAULT '{}'::text[] NOT NULL,
	"participant_token_hash" text NOT NULL,
	"is_owner" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_order_participants_participant_token_hash_unique" UNIQUE("participant_token_hash")
);
--> statement-breakpoint
CREATE TABLE "group_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"restaurant_id" text,
	"invite_token_hash" text NOT NULL,
	"status" "group_order_status" DEFAULT 'open' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_orders_invite_token_hash_unique" UNIQUE("invite_token_hash"),
	CONSTRAINT "group_orders_version_positive_check" CHECK ("group_orders"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "group_order_items" ADD CONSTRAINT "group_order_items_group_order_id_group_orders_id_fk" FOREIGN KEY ("group_order_id") REFERENCES "public"."group_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_order_items" ADD CONSTRAINT "group_order_items_participant_id_group_order_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."group_order_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_order_items" ADD CONSTRAINT "group_order_items_dish_id_dishes_id_fk" FOREIGN KEY ("dish_id") REFERENCES "public"."dishes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_order_participants" ADD CONSTRAINT "group_order_participants_group_order_id_group_orders_id_fk" FOREIGN KEY ("group_order_id") REFERENCES "public"."group_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_order_participants" ADD CONSTRAINT "group_order_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "group_items_unique_idx" ON "group_order_items" USING btree ("group_order_id","participant_id","dish_id");--> statement-breakpoint
CREATE INDEX "group_items_group_idx" ON "group_order_items" USING btree ("group_order_id");--> statement-breakpoint
CREATE INDEX "group_participants_group_idx" ON "group_order_participants" USING btree ("group_order_id");--> statement-breakpoint
CREATE INDEX "group_orders_owner_idx" ON "group_orders" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "group_orders_expires_idx" ON "group_orders" USING btree ("expires_at");