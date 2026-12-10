ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check CHECK (
    role IN ('observer','committee_head','control','grader','admin','super_admin')
  ),
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS user_committee_assignments (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  committee_id text NOT NULL REFERENCES committees(id) ON DELETE CASCADE,
  assigned_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, committee_id)
);

INSERT INTO user_committee_assignments(user_id, committee_id)
SELECT id, committee_id FROM users WHERE committee_id IS NOT NULL
ON CONFLICT DO NOTHING;

CREATE INDEX IF NOT EXISTS user_committee_assignments_committee
  ON user_committee_assignments(committee_id, user_id);
