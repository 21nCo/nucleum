-- The queue adapter uses an unqualified table name, so reject a conflicting store outside public.
DO $queue$
DECLARE
  conflicting_schema text;
BEGIN
  SELECT n.nspname INTO conflicting_schema
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relname = 'queue_billfn_jobs'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND c.relpersistence <> 't'
      AND n.nspname <> 'public'
    ORDER BY n.nspname
    LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'queue_billfn_jobs exists outside public in schema %', conflicting_schema;
  END IF;
END;
$queue$;
--> statement-breakpoint
-- PostgreSQL table and indexes from @superfunctions/queue 0.2.0.
CREATE TABLE public."queue_billfn_jobs" (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  queue TEXT NOT NULL,
  payload JSON NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'leased', 'dead')),
  attempt INTEGER NOT NULL DEFAULT 0,
  available_at BIGINT NOT NULL,
  lease_until BIGINT,
  dedupe_key TEXT,
  last_error TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
--> statement-breakpoint
CREATE INDEX "queue_billfn_jobs_available_idx" ON public."queue_billfn_jobs" (queue, state, available_at, id);
--> statement-breakpoint
CREATE INDEX "queue_billfn_jobs_lease_idx" ON public."queue_billfn_jobs" (queue, state, lease_until);
--> statement-breakpoint
CREATE UNIQUE INDEX "queue_billfn_jobs_dedupe_idx" ON public."queue_billfn_jobs" (queue, dedupe_key) WHERE dedupe_key IS NOT NULL AND state IN ('pending', 'leased');
