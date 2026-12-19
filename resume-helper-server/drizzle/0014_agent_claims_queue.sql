ALTER TABLE "agent_claims" ADD COLUMN "gave_up_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_claims" ADD COLUMN "gave_up_reason" text DEFAULT '' NOT NULL;