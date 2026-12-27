CREATE TYPE "public"."agent_outcome" AS ENUM('completed', 'clarification', 'awaiting_confirmation', 'order_placed', 'cancelled', 'error', 'limit_reached');--> statement-breakpoint
CREATE TYPE "public"."cost_measurement" AS ENUM('measured', 'estimated', 'unavailable');--> statement-breakpoint
CREATE TABLE "agent_turn_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"request_id" text,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"model_call_count" integer DEFAULT 0 NOT NULL,
	"executed_tool_call_count" integer DEFAULT 0 NOT NULL,
	"blocked_tool_call_count" integer DEFAULT 0 NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"estimated_cost_usd" double precision,
	"cost_measurement" "cost_measurement" DEFAULT 'unavailable' NOT NULL,
	"total_latency_ms" integer NOT NULL,
	"tool_latencies" jsonb,
	"errors" jsonb,
	"recovery_attempts" integer DEFAULT 0 NOT NULL,
	"outcome" "agent_outcome" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "session_number" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "state" jsonb;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "internal_confirmation_id" text;--> statement-breakpoint
ALTER TABLE "agent_turn_logs" ADD CONSTRAINT "agent_turn_logs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_turn_logs" ADD CONSTRAINT "agent_turn_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_turn_logs_conv_created_idx" ON "agent_turn_logs" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_turn_logs_user_created_idx" ON "agent_turn_logs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_turn_logs_outcome_idx" ON "agent_turn_logs" USING btree ("outcome");