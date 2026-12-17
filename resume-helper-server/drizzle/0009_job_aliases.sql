CREATE TABLE "job_aliases" (
	"source" text NOT NULL,
	"source_job_id" text NOT NULL,
	"job_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_aliases_source_source_job_id_pk" PRIMARY KEY("source","source_job_id")
);
--> statement-breakpoint
ALTER TABLE "job_aliases" ADD CONSTRAINT "job_aliases_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_aliases_job_idx" ON "job_aliases" USING btree ("job_id");