CREATE TABLE "resume_revision" (
	"owner_id" text NOT NULL,
	"job_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"job_revision" integer NOT NULL,
	"profile_revision" integer NOT NULL,
	"rule_version" integer NOT NULL,
	"template" integer NOT NULL,
	"approved" boolean NOT NULL,
	"facts" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resume_revision_pk" PRIMARY KEY("owner_id","job_id","revision"),
	CONSTRAINT "resume_revision_positive" CHECK ("resume_revision"."revision" > 0 and "resume_revision"."template" > 0)
);
--> statement-breakpoint
ALTER TABLE "resume_revision" ADD CONSTRAINT "resume_revision_match_fk" FOREIGN KEY ("owner_id","job_id","job_revision","profile_revision","rule_version") REFERENCES "public"."job_match"("owner_id","job_id","job_revision","profile_revision","rule_version") ON DELETE no action ON UPDATE no action;