CREATE SEQUENCE IF NOT EXISTS exam_serial_code_seq AS integer MINVALUE 1 MAXVALUE 999 START WITH 1;
CREATE SEQUENCE IF NOT EXISTS committee_serial_code_seq AS integer MINVALUE 1 MAXVALUE 99999 START WITH 1;

ALTER TABLE exams ADD COLUMN IF NOT EXISTS serial_code text;
WITH numbered AS (
  SELECT id, row_number() OVER (ORDER BY created_at, id) AS n
  FROM exams
  WHERE serial_code IS NULL
)
UPDATE exams e
SET serial_code=lpad(numbered.n::text, 3, '0')
FROM numbered
WHERE e.id=numbered.id;
ALTER TABLE exams ALTER COLUMN serial_code SET DEFAULT lpad(nextval('exam_serial_code_seq')::text, 3, '0');
ALTER TABLE exams ALTER COLUMN serial_code SET NOT NULL;
ALTER TABLE exams DROP CONSTRAINT IF EXISTS exams_serial_code_format;
ALTER TABLE exams ADD CONSTRAINT exams_serial_code_format CHECK (serial_code ~ '^[0-9]{3}$');
CREATE UNIQUE INDEX IF NOT EXISTS exams_serial_code_unique ON exams(serial_code);
SELECT setval(
  'exam_serial_code_seq',
  greatest(1, least(coalesce((SELECT max(serial_code::integer) FROM exams), 0) + 1, 999)),
  coalesce((SELECT max(serial_code::integer) FROM exams), 0) > 0
);

ALTER TABLE committees ADD COLUMN IF NOT EXISTS serial_code text;
WITH numbered AS (
  SELECT id, row_number() OVER (ORDER BY exam_id, id) AS n
  FROM committees
  WHERE serial_code IS NULL
)
UPDATE committees c
SET serial_code=lpad(numbered.n::text, 5, '0')
FROM numbered
WHERE c.id=numbered.id;
ALTER TABLE committees ALTER COLUMN serial_code SET DEFAULT lpad(nextval('committee_serial_code_seq')::text, 5, '0');
ALTER TABLE committees ALTER COLUMN serial_code SET NOT NULL;
ALTER TABLE committees DROP CONSTRAINT IF EXISTS committees_serial_code_format;
ALTER TABLE committees ADD CONSTRAINT committees_serial_code_format CHECK (serial_code ~ '^[0-9]{5}$');
CREATE UNIQUE INDEX IF NOT EXISTS committees_serial_code_unique ON committees(serial_code);
SELECT setval(
  'committee_serial_code_seq',
  greatest(1, least(coalesce((SELECT max(serial_code::integer) FROM committees), 0) + 1, 99999)),
  coalesce((SELECT max(serial_code::integer) FROM committees), 0) > 0
);

CREATE TABLE IF NOT EXISTS committee_serial_ranges (
  committee_id text PRIMARY KEY REFERENCES committees(id) ON DELETE CASCADE,
  exam_id text NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  range_start integer NOT NULL DEFAULT 1 CHECK (range_start BETWEEN 1 AND 9999),
  range_end integer NOT NULL DEFAULT 9999 CHECK (range_end BETWEEN range_start AND 9999),
  next_sequence integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (exam_id, committee_id),
  CHECK (next_sequence BETWEEN range_start AND range_end + 1)
);
INSERT INTO committee_serial_ranges(committee_id, exam_id)
SELECT id, exam_id FROM committees
ON CONFLICT (committee_id) DO NOTHING;

CREATE OR REPLACE FUNCTION amana_create_committee_serial_range() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  INSERT INTO committee_serial_ranges(committee_id, exam_id)
  VALUES (NEW.id, NEW.exam_id);
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS committees_create_serial_range ON committees;
CREATE TRIGGER committees_create_serial_range
  AFTER INSERT ON committees
  FOR EACH ROW EXECUTE FUNCTION amana_create_committee_serial_range();

ALTER TABLE committee_serial_ranges ENABLE ROW LEVEL SECURITY;
CREATE POLICY committee_serial_ranges_read_scope ON committee_serial_ranges FOR SELECT USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=committee_serial_ranges.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
CREATE POLICY committee_serial_ranges_update_scope ON committee_serial_ranges FOR UPDATE
USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=committee_serial_ranges.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
)
WITH CHECK (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=committee_serial_ranges.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
