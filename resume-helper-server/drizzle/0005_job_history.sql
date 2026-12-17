CREATE TABLE "job_history" (
	"job_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"resumed_at" timestamp with time zone,
	"applied_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "job_history" ADD CONSTRAINT "job_history_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_history" ADD CONSTRAINT "job_history_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_history_job_profile_unique" ON "job_history" USING btree ("job_id","profile_id");--> statement-breakpoint
INSERT INTO "job_history" ("job_id", "profile_id", "resumed_at")
SELECT "job_id", "profile_id", min("created_at") FROM "resume_versions" GROUP BY "job_id", "profile_id"
ON CONFLICT ("job_id", "profile_id") DO NOTHING;--> statement-breakpoint
INSERT INTO "job_history" ("job_id", "profile_id", "resumed_at")
SELECT "job_id", "profile_id", min("created_at") FROM "resume_deletions" GROUP BY "job_id", "profile_id"
ON CONFLICT ("job_id", "profile_id") DO NOTHING;--> statement-breakpoint
INSERT INTO "job_history" ("job_id", "profile_id", "applied_at")
SELECT "job_id", "profile_id", min(coalesce("applied_at", "created_at")) FROM "applications" WHERE "status" <> 'saved' GROUP BY "job_id", "profile_id"
ON CONFLICT ("job_id", "profile_id") DO UPDATE SET "applied_at" = EXCLUDED."applied_at";
