CREATE TABLE IF NOT EXISTS offline_event_log (
  id text PRIMARY KEY,
  client_event_id text NOT NULL UNIQUE,
  actor_id text NOT NULL REFERENCES users(id),
  exam_id text REFERENCES exams(id),
  committee_id text REFERENCES committees(id),
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS offline_event_actor ON offline_event_log(actor_id,created_at DESC);
CREATE INDEX IF NOT EXISTS offline_event_exam ON offline_event_log(exam_id,created_at DESC);

ALTER TABLE offline_event_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY offline_event_read_scope ON offline_event_log FOR SELECT USING (
  amana_global_access()
  OR actor_id=amana_user_id()
  OR (
    committee_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=offline_event_log.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
);
CREATE POLICY offline_event_insert_scope ON offline_event_log FOR INSERT WITH CHECK (
  amana_global_access()
  OR actor_id=amana_user_id()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_recovery_codes jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS exam_committee_summary (
  exam_id text NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  committee_id text NOT NULL REFERENCES committees(id) ON DELETE CASCADE,
  printed int NOT NULL DEFAULT 0,
  distributed int NOT NULL DEFAULT 0,
  bound int NOT NULL DEFAULT 0,
  submitted int NOT NULL DEFAULT 0,
  received_control int NOT NULL DEFAULT 0,
  received_grading int NOT NULL DEFAULT 0,
  open_flags int NOT NULL DEFAULT 0,
  refreshed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (exam_id,committee_id)
);

CREATE OR REPLACE FUNCTION refresh_exam_committee_summary(target_exam_id text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE affected integer;
BEGIN
  DELETE FROM exam_committee_summary
  WHERE target_exam_id IS NULL OR exam_id=target_exam_id;
  INSERT INTO exam_committee_summary(
    exam_id,committee_id,printed,distributed,bound,submitted,
    received_control,received_grading,open_flags,refreshed_at
  )
  SELECT c.exam_id,c.id,
         coalesce(s.printed,0),
         coalesce(d.distributed,0),
         coalesce(b.bound,0),
         coalesce(u.submitted,0),
         coalesce(u.received_control,0),
         coalesce(u.received_grading,0),
         coalesce(f.open_flags,0),
         now()
  FROM committees c
  LEFT JOIN (SELECT committee_id,exam_id,count(*)::int AS printed FROM sheets GROUP BY committee_id,exam_id) s
    ON s.committee_id=c.id AND s.exam_id=c.exam_id
  LEFT JOIN (SELECT committee_id,exam_id,sum(quantity)::int AS distributed FROM committee_distribution_events GROUP BY committee_id,exam_id) d
    ON d.committee_id=c.id AND d.exam_id=c.exam_id
  LEFT JOIN (SELECT committee_id,count(*)::int AS bound FROM bindings GROUP BY committee_id) b
    ON b.committee_id=c.id
  LEFT JOIN (
    SELECT committee_id,
      count(DISTINCT sheet_id) FILTER (WHERE stage='committee_submit')::int AS submitted,
      count(DISTINCT sheet_id) FILTER (WHERE stage='control_receive' AND payload->>'result'='match')::int AS received_control,
      count(DISTINCT sheet_id) FILTER (WHERE stage='grading_receive' AND payload->>'result'='match')::int AS received_grading
    FROM custody_events GROUP BY committee_id
  ) u ON u.committee_id=c.id
  LEFT JOIN (SELECT committee_id,exam_id,count(*)::int AS open_flags FROM flags WHERE status='open' GROUP BY committee_id,exam_id) f
    ON f.committee_id=c.id AND f.exam_id=c.exam_id
  WHERE target_exam_id IS NULL OR c.exam_id=target_exam_id;
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN affected;
END
$$;

ALTER TABLE exam_committee_summary ENABLE ROW LEVEL SECURITY;
CREATE POLICY exam_committee_summary_read_scope ON exam_committee_summary FOR SELECT USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=exam_committee_summary.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);

SELECT refresh_exam_committee_summary(NULL);
