ALTER TABLE users ADD COLUMN IF NOT EXISTS exam_id text REFERENCES exams(id);

UPDATE users
SET exam_id = (SELECT c.exam_id FROM committees c WHERE c.id=users.committee_id)
WHERE exam_id IS NULL AND committee_id IS NOT NULL;

UPDATE users
SET exam_id = (SELECT e.id FROM exams e ORDER BY e.created_at LIMIT 1)
WHERE exam_id IS NULL AND role IN ('control','grader');

CREATE TABLE IF NOT EXISTS sheet_layouts (
  id text PRIMARY KEY,
  exam_id text NOT NULL REFERENCES exams(id),
  subject text NOT NULL,
  question_count int NOT NULL CHECK (question_count BETWEEN 1 AND 50),
  choice_style text NOT NULL CHECK (choice_style IN ('latin','arabic')),
  essay_count int NOT NULL DEFAULT 0 CHECK (essay_count BETWEEN 0 AND 20),
  essay_lines int NOT NULL DEFAULT 5 CHECK (essay_lines BETWEEN 1 AND 12),
  answer_key text,
  key_set_by text REFERENCES users(id),
  key_set_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(exam_id, subject, question_count, choice_style, essay_count, essay_lines)
);

ALTER TABLE sheets ADD COLUMN IF NOT EXISTS layout_id text REFERENCES sheet_layouts(id);

INSERT INTO sheet_layouts(id, exam_id, subject, question_count, choice_style, essay_count, essay_lines)
SELECT 'legacy-' || e.id, e.id, e.name, 50, 'arabic', 0, 5
FROM exams e
ON CONFLICT (id) DO NOTHING;

UPDATE sheets
SET layout_id = 'legacy-' || exam_id
WHERE layout_id IS NULL;

ALTER TABLE sheets ALTER COLUMN layout_id SET NOT NULL;
