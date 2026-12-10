CREATE TABLE "master_resume" (
	"owner_id" text NOT NULL,
	"revision" integer GENERATED ALWAYS AS IDENTITY (sequence name "master_resume_revision_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"pdf_id" uuid NOT NULL,
	"docx_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "master_resume_pk" PRIMARY KEY("owner_id","revision")
);
--> statement-breakpoint
CREATE TABLE "resume_asset" (
	"owner_id" text NOT NULL,
	"id" uuid NOT NULL,
	"format" text NOT NULL,
	"size" integer NOT NULL,
	"digest" text NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	CONSTRAINT "resume_asset_pk" PRIMARY KEY("owner_id","id"),
	CONSTRAINT "resume_asset_format_size" CHECK ("resume_asset"."format" in ('pdf','docx') and "resume_asset"."size" between 1 and 2097152
    and octet_length("resume_asset"."ciphertext") = "resume_asset"."size" + 28 and "resume_asset"."digest" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "resume_revision" ADD COLUMN "master_revision" integer;--> statement-breakpoint
ALTER TABLE "resume_revision" ADD COLUMN "changes" jsonb;--> statement-breakpoint
ALTER TABLE "resume_revision" ADD COLUMN "accepted" jsonb;--> statement-breakpoint
ALTER TABLE "resume_revision" ADD COLUMN "final_pdf_id" uuid;--> statement-breakpoint
ALTER TABLE "master_resume" ADD CONSTRAINT "master_resume_pdf_fk" FOREIGN KEY ("owner_id","pdf_id") REFERENCES "public"."resume_asset"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_resume" ADD CONSTRAINT "master_resume_docx_fk" FOREIGN KEY ("owner_id","docx_id") REFERENCES "public"."resume_asset"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_asset" ADD CONSTRAINT "resume_asset_owner_id_owner_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owner"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_revision" ADD CONSTRAINT "resume_revision_master_fk" FOREIGN KEY ("owner_id","master_revision") REFERENCES "public"."master_resume"("owner_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_revision" ADD CONSTRAINT "resume_revision_final_fk" FOREIGN KEY ("owner_id","final_pdf_id") REFERENCES "public"."resume_asset"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_revision" ADD CONSTRAINT "resume_revision_master_state" CHECK (("resume_revision"."master_revision" is null and "resume_revision"."changes" is null
     and "resume_revision"."accepted" is null and "resume_revision"."final_pdf_id" is null) or
    ("resume_revision"."master_revision" is not null and "resume_revision"."changes" is not null and
      ((not "resume_revision"."approved" and "resume_revision"."final_pdf_id" is null) or
       ("resume_revision"."approved" and case when jsonb_typeof("resume_revision"."accepted") = 'array'
         then (jsonb_array_length("resume_revision"."accepted") > 0) = ("resume_revision"."final_pdf_id" is not null) else false end))));