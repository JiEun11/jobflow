CREATE TABLE "job_match" (
	"owner_id" text NOT NULL,
	"job_id" uuid NOT NULL,
	"job_revision" integer NOT NULL,
	"profile_revision" integer NOT NULL,
	"rule_version" integer NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"result" jsonb NOT NULL,
	CONSTRAINT "job_match_pk" PRIMARY KEY("owner_id","job_id","job_revision","profile_revision","rule_version")
);
--> statement-breakpoint
ALTER TABLE "job_match" ADD CONSTRAINT "job_match_profile_revision_fk" FOREIGN KEY ("owner_id","profile_revision") REFERENCES "public"."profile_version"("owner_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_match" ADD CONSTRAINT "job_match_jd_revision_fk" FOREIGN KEY ("job_id","job_revision") REFERENCES "jobflow_collection"."job_snapshot"("job_id","revision") ON DELETE no action ON UPDATE no action;
