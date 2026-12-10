ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at timestamptz;

CREATE TABLE IF NOT EXISTS manual_entry_events (
  id text PRIMARY KEY,
  exam_id text NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  sheet_id text NOT NULL REFERENCES sheets(id) ON DELETE CASCADE,
  committee_id text NOT NULL REFERENCES committees(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 500),
  student_code text NOT NULL,
  entered_by text NOT NULL REFERENCES users(id),
  approved_by text NOT NULL REFERENCES users(id),
  approved_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS manual_entry_exam ON manual_entry_events(exam_id,committee_id,created_at);

CREATE TABLE IF NOT EXISTS training_sessions (
  id text PRIMARY KEY,
  exam_id text NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  committee_id text NOT NULL REFERENCES committees(id) ON DELETE CASCADE,
  created_by text NOT NULL REFERENCES users(id),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS training_session_one_active
  ON training_sessions(committee_id) WHERE active;

ALTER TABLE manual_entry_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE training_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY manual_entry_read_scope ON manual_entry_events FOR SELECT USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=manual_entry_events.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
CREATE POLICY manual_entry_insert_scope ON manual_entry_events FOR INSERT WITH CHECK (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=manual_entry_events.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
CREATE POLICY training_read_scope ON training_sessions FOR SELECT USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=training_sessions.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
CREATE POLICY training_write_scope ON training_sessions FOR ALL USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=training_sessions.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
) WITH CHECK (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=training_sessions.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
