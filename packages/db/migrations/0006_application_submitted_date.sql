ALTER TABLE "application" ADD COLUMN "submitted_date" date;
--> statement-breakpoint
WITH confirmed AS (
  SELECT a.owner_id, a.id, a.submitted_at, e.timezone
  FROM public.application a
  CROSS JOIN LATERAL (
    SELECT event.submission->>'timezone' AS timezone
    FROM public.application_event event
    WHERE event.owner_id = a.owner_id AND event.application_id = a.id
      AND event.submission->>'at' IS NOT NULL
    ORDER BY event.revision DESC
    LIMIT 1
  ) e
  WHERE a.submitted_at IS NOT NULL
)
UPDATE public.application a
SET submitted_date = CASE
  WHEN c.timezone ~ '^[+-][0-9]{2}:[0-9]{2}$'
    THEN (c.submitted_at AT TIME ZONE c.timezone::interval)::date
  WHEN EXISTS (SELECT 1 FROM pg_timezone_names tz WHERE tz.name = c.timezone)
    THEN (c.submitted_at AT TIME ZONE c.timezone)::date
  ELSE NULL
END
FROM confirmed c
WHERE a.owner_id = c.owner_id AND a.id = c.id;
--> statement-breakpoint
CREATE INDEX "application_owner_id_submitted_date_index" ON "application" USING btree ("owner_id","submitted_date");
