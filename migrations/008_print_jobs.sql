CREATE TABLE IF NOT EXISTS print_jobs (
  id text PRIMARY KEY,
  request_id text NOT NULL,
  exam_id text NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  committee_id text REFERENCES committees(id) ON DELETE CASCADE,
  venue_node_id text REFERENCES org_nodes(id),
  kind text NOT NULL CHECK (kind IN ('committee_pdf','venue_zip')),
  status text NOT NULL CHECK (status IN ('queued','running','completed','failed')),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  total_items integer NOT NULL DEFAULT 0 CHECK (total_items >= 0),
  completed_items integer NOT NULL DEFAULT 0 CHECK (completed_items >= 0),
  error text,
  requested_by text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (request_id)
);
CREATE INDEX IF NOT EXISTS print_jobs_exam_status ON print_jobs(exam_id,status,created_at);
CREATE INDEX IF NOT EXISTS print_jobs_committee ON print_jobs(committee_id,created_at);

CREATE TABLE IF NOT EXISTS print_artifacts (
  id text PRIMARY KEY,
  job_id text NOT NULL UNIQUE REFERENCES print_jobs(id) ON DELETE CASCADE,
  mime_type text NOT NULL,
  filename text NOT NULL,
  data bytea NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE print_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE print_artifacts ENABLE ROW LEVEL SECURITY;

CREATE POLICY print_jobs_read_scope ON print_jobs FOR SELECT USING (
  amana_global_access()
  OR (
    committee_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=print_jobs.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
  OR (
    venue_node_id IS NOT NULL
    AND amana_node_in_scope(venue_node_id)
  )
);
CREATE POLICY print_jobs_insert_scope ON print_jobs FOR INSERT WITH CHECK (
  amana_global_access()
  OR (
    committee_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=print_jobs.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
  OR (
    venue_node_id IS NOT NULL
    AND amana_node_in_scope(venue_node_id)
  )
);
CREATE POLICY print_jobs_update_scope ON print_jobs FOR UPDATE USING (
  amana_global_access()
  OR (
    committee_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=print_jobs.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
  OR (
    venue_node_id IS NOT NULL
    AND amana_node_in_scope(venue_node_id)
  )
) WITH CHECK (
  amana_global_access()
  OR (
    committee_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=print_jobs.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
  OR (
    venue_node_id IS NOT NULL
    AND amana_node_in_scope(venue_node_id)
  )
);

CREATE POLICY print_artifacts_read_scope ON print_artifacts FOR SELECT USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM print_jobs j
    WHERE j.id=print_artifacts.job_id
      AND (
        (j.committee_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM committees c WHERE c.id=j.committee_id AND amana_node_in_scope(c.org_node_id)))
        OR (j.venue_node_id IS NOT NULL AND amana_node_in_scope(j.venue_node_id))
      )
  )
);
CREATE POLICY print_artifacts_insert_scope ON print_artifacts FOR INSERT WITH CHECK (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM print_jobs j
    WHERE j.id=print_artifacts.job_id
      AND (
        (j.committee_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM committees c WHERE c.id=j.committee_id AND amana_node_in_scope(c.org_node_id)))
        OR (j.venue_node_id IS NOT NULL AND amana_node_in_scope(j.venue_node_id))
      )
  )
);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id text PRIMARY KEY,
  actor_id text NOT NULL REFERENCES users(id),
  actor_role text,
  action text NOT NULL,
  scope text,
  exam_id text REFERENCES exams(id),
  committee_id text REFERENCES committees(id),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_created ON admin_audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_actor ON admin_audit_log(actor_id,created_at DESC);

ALTER TABLE admin_audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_audit_read_scope ON admin_audit_log FOR SELECT USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=admin_audit_log.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
CREATE POLICY admin_audit_insert_scope ON admin_audit_log FOR INSERT WITH CHECK (
  amana_global_access()
  OR (
    committee_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=admin_audit_log.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
);
