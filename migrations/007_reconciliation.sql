ALTER TABLE exams ADD COLUMN IF NOT EXISTS submission_deadline timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS committees_id_exam_unique ON committees(id, exam_id);

CREATE TABLE IF NOT EXISTS committee_distribution_events (
  id text PRIMARY KEY,
  request_id text NOT NULL,
  exam_id text NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  committee_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  distributed_by text NOT NULL REFERENCES users(id),
  distributed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (committee_id, exam_id) REFERENCES committees(id, exam_id) ON DELETE CASCADE,
  UNIQUE (committee_id, request_id)
);
CREATE INDEX IF NOT EXISTS committee_distribution_exam_committee
  ON committee_distribution_events(exam_id, committee_id, distributed_at);

ALTER TABLE committee_distribution_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY distribution_events_read_scope ON committee_distribution_events FOR SELECT USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=committee_distribution_events.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
CREATE POLICY distribution_events_insert_scope ON committee_distribution_events FOR INSERT WITH CHECK (
  (
    amana_global_access()
    OR EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=committee_distribution_events.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
  AND (
    current_setting('amana.system', true)='true'
    OR distributed_by=amana_user_id()
  )
);
ALTER TABLE committee_distribution_events FORCE ROW LEVEL SECURITY;
