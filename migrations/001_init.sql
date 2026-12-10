-- Amana schema. Plain Postgres (works on Supabase, any Postgres 13+, and PGlite for local dev).
CREATE TABLE IF NOT EXISTS exams (
  id text PRIMARY KEY,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'open',            -- open | approved
  answer_key text,                                -- e.g. "ABCD..." (50 chars) used for grading
  mismatch_k int,                                 -- per-exam override of K
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS committees (
  id text PRIMARY KEY,
  exam_id text NOT NULL REFERENCES exams(id),
  name text NOT NULL,
  expected_students int
);
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  display_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('observer','committee_head','control','grader','admin')),
  committee_id text REFERENCES committees(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sheets (
  id text PRIMARY KEY,
  serial text NOT NULL UNIQUE,
  exam_id text NOT NULL REFERENCES exams(id),
  status text NOT NULL DEFAULT 'issued',          -- issued | bound | submitted | control_received | grading_received | disputed
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bindings (
  id text PRIMARY KEY,
  sheet_id text NOT NULL UNIQUE REFERENCES sheets(id),   -- one sheet, one student, enforced by the database
  student_code text NOT NULL,
  student_name_enc text,                                  -- AES-GCM, nulled by the retention job
  committee_id text NOT NULL REFERENCES committees(id),
  observer_id text NOT NULL REFERENCES users(id),
  client_id text UNIQUE,                                  -- idempotency key from the offline queue
  scanned_at timestamptz,                                 -- device clock when the observer scanned
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS images (
  id text PRIMARY KEY,
  mime text NOT NULL,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fingerprints (
  id text PRIMARY KEY,
  sheet_id text NOT NULL REFERENCES sheets(id),
  stage text NOT NULL,
  attempt int NOT NULL DEFAULT 1,
  answers_vector jsonb NOT NULL,                  -- {a: "ABCD-*?...", c: [confidence per question]}
  fingerprint_hash text NOT NULL,
  code_digits text NOT NULL,
  confidence real NOT NULL,
  image_ref text REFERENCES images(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fingerprints_sheet ON fingerprints(sheet_id, stage);
CREATE TABLE IF NOT EXISTS custody_events (
  seq serial PRIMARY KEY,                         -- chain order within an exam
  id text NOT NULL UNIQUE,
  exam_id text NOT NULL REFERENCES exams(id),
  sheet_id text NOT NULL REFERENCES sheets(id),
  stage text NOT NULL,
  actor_id text NOT NULL,
  committee_id text,
  ts text NOT NULL,                               -- ISO string, hashed verbatim
  payload jsonb NOT NULL,
  prev_hash text NOT NULL,
  hash text NOT NULL
);
CREATE INDEX IF NOT EXISTS custody_exam ON custody_events(exam_id, seq);
CREATE INDEX IF NOT EXISTS custody_sheet ON custody_events(sheet_id);
CREATE TABLE IF NOT EXISTS flags (
  id text PRIMARY KEY,
  exam_id text NOT NULL REFERENCES exams(id),
  sheet_id text REFERENCES sheets(id),
  committee_id text,
  type text NOT NULL,   -- forged_signature | duplicate_binding | duplicate_student | duplicate_scan | mismatch | low_quality | code_mismatch | not_bound | wrong_committee | count_mismatch | late_close
  severity text NOT NULL CHECK (severity IN ('low','medium','high')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'open',            -- open | resolved
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_by text,
  resolved_note text,
  resolved_at timestamptz
);
CREATE TABLE IF NOT EXISTS receipts (
  sheet_id text PRIMARY KEY REFERENCES sheets(id),
  token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS committee_closures (
  committee_id text PRIMARY KEY REFERENCES committees(id),
  present_count int NOT NULL,
  bound_count int NOT NULL,
  submitted_count int NOT NULL,
  closed_by text NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS grades (
  sheet_id text PRIMARY KEY REFERENCES sheets(id),
  score int NOT NULL,
  total int NOT NULL,
  details jsonb NOT NULL,
  graded_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
