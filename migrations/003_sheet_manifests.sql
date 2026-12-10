ALTER TABLE sheet_layouts
  DROP CONSTRAINT IF EXISTS sheet_layouts_question_count_check,
  DROP CONSTRAINT IF EXISTS sheet_layouts_choice_style_check,
  DROP CONSTRAINT IF EXISTS sheet_layouts_exam_id_subject_question_count_choice_style_essay_count_essay_lines_key;

ALTER TABLE sheet_layouts
  ADD COLUMN IF NOT EXISTS exam_round text NOT NULL DEFAULT 'الدور الأول',
  ADD COLUMN IF NOT EXISTS exam_year int NOT NULL DEFAULT 2026,
  ADD COLUMN IF NOT EXISTS choice_count int NOT NULL DEFAULT 4,
  ADD COLUMN IF NOT EXISTS true_false boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS answer_columns int NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS demo_watermark boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS manifest jsonb;

ALTER TABLE sheet_layouts
  ADD CONSTRAINT sheet_layouts_question_count_check CHECK (question_count BETWEEN 1 AND 100),
  ADD CONSTRAINT sheet_layouts_choice_style_check CHECK (choice_style IN ('latin','arabic','numeric')),
  ADD CONSTRAINT sheet_layouts_choice_count_check CHECK (
    (true_false AND choice_count = 2) OR (NOT true_false AND choice_count BETWEEN 3 AND 6)
  ),
  ADD CONSTRAINT sheet_layouts_answer_columns_check CHECK (answer_columns BETWEEN 2 AND 4),
  ADD CONSTRAINT sheet_layouts_exam_year_check CHECK (exam_year BETWEEN 2000 AND 2100);

CREATE TABLE IF NOT EXISTS sheet_templates (
  id text PRIMARY KEY,
  exam_id text NOT NULL REFERENCES exams(id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  config jsonb NOT NULL,
  created_by text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (exam_id, name)
);
