ALTER TABLE sheets ADD COLUMN IF NOT EXISTS voided_at timestamptz;
ALTER TABLE sheets ADD COLUMN IF NOT EXISTS void_reason text;

CREATE TABLE IF NOT EXISTS sheet_replacements (
  id text PRIMARY KEY,
  exam_id text NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  old_sheet_id text NOT NULL REFERENCES sheets(id),
  replacement_sheet_id text NOT NULL UNIQUE REFERENCES sheets(id),
  reason text NOT NULL CHECK (reason IN ('lost','damaged')),
  reason_note text NOT NULL CHECK (length(trim(reason_note)) BETWEEN 3 AND 500),
  committee_id text NOT NULL REFERENCES committees(id),
  actor_id text NOT NULL REFERENCES users(id),
  approved_by text NOT NULL REFERENCES users(id),
  approved_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (old_sheet_id, replacement_sheet_id)
);
CREATE INDEX IF NOT EXISTS sheet_replacements_exam ON sheet_replacements(exam_id,created_at);
CREATE INDEX IF NOT EXISTS sheet_replacements_old ON sheet_replacements(old_sheet_id);
CREATE INDEX IF NOT EXISTS sheet_replacements_replacement ON sheet_replacements(replacement_sheet_id);

ALTER TABLE sheet_replacements ENABLE ROW LEVEL SECURITY;
CREATE POLICY sheet_replacements_read_scope ON sheet_replacements FOR SELECT USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=sheet_replacements.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
CREATE POLICY sheet_replacements_insert_scope ON sheet_replacements FOR INSERT WITH CHECK (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=sheet_replacements.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
