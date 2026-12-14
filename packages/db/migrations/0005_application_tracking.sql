CREATE TABLE "application" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"job_id" uuid,
	"company" text NOT NULL,
	"title" text NOT NULL,
	"jd_url" text NOT NULL,
	"apply_url" text NOT NULL,
	"jd_key" text NOT NULL,
	"apply_key" text NOT NULL,
	"stage" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"submitted_at" timestamp (3) with time zone,
	"next_action" text DEFAULT '' NOT NULL,
	"follow_up_on" date,
	"notes" text DEFAULT '' NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_owner_id_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "application_owner_id_job_id_unique" UNIQUE("owner_id","job_id")
);
--> statement-breakpoint
CREATE TABLE "application_event" (
	"owner_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"stage" text NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"submission" jsonb,
	CONSTRAINT "application_event_owner_id_application_id_revision_pk" PRIMARY KEY("owner_id","application_id","revision")
);
--> statement-breakpoint
ALTER TABLE "application" ADD CONSTRAINT "application_owner_id_owner_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owner"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application" ADD CONSTRAINT "application_job_id_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "jobflow_collection"."job"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_event" ADD CONSTRAINT "application_event_owner_id_application_id_application_owner_id_id_fk" FOREIGN KEY ("owner_id","application_id") REFERENCES "public"."application"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_owner_id_jd_key_index" ON "application" USING btree ("owner_id","jd_key");--> statement-breakpoint
CREATE INDEX "application_owner_id_apply_key_index" ON "application" USING btree ("owner_id","apply_key");--> statement-breakpoint
CREATE INDEX "application_owner_id_updated_at_id_index" ON "application" USING btree ("owner_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "application_owner_id_submitted_at_index" ON "application" USING btree ("owner_id","submitted_at");--> statement-breakpoint
CREATE INDEX "application_event_owner_id_at_index" ON "application_event" USING btree ("owner_id","at");