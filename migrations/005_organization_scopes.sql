CREATE TABLE IF NOT EXISTS org_nodes (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  node_type text NOT NULL CHECK (node_type IN ('ministry','governorate','education_directorate','exam_venue','committee')),
  parent_id text REFERENCES org_nodes(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((node_type = 'ministry') = (parent_id IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS org_nodes_one_ministry
  ON org_nodes(node_type) WHERE node_type='ministry';
DROP INDEX IF EXISTS org_nodes_unique_sibling_name;
CREATE UNIQUE INDEX org_nodes_unique_sibling_name
  ON org_nodes(parent_id, lower(name)) WHERE node_type <> 'committee';

CREATE TABLE IF NOT EXISTS org_node_closure (
  ancestor_id text NOT NULL REFERENCES org_nodes(id) ON DELETE CASCADE,
  descendant_id text NOT NULL REFERENCES org_nodes(id) ON DELETE CASCADE,
  depth int NOT NULL CHECK (depth >= 0),
  PRIMARY KEY (ancestor_id, descendant_id)
);
CREATE INDEX IF NOT EXISTS org_node_closure_descendant
  ON org_node_closure(descendant_id, ancestor_id);

INSERT INTO org_nodes(id, name, node_type, parent_id)
VALUES ('org-ministry-eg', 'وزارة التربية والتعليم', 'ministry', NULL)
ON CONFLICT (id) DO NOTHING;
INSERT INTO org_nodes(id, name, node_type, parent_id)
VALUES
  ('org-legacy-governorate', 'محافظة غير محددة (بيانات سابقة)', 'governorate', 'org-ministry-eg'),
  ('org-legacy-directorate', 'إدارة غير محددة (بيانات سابقة)', 'education_directorate', 'org-legacy-governorate'),
  ('org-legacy-venue', 'مقر غير محدد (بيانات سابقة)', 'exam_venue', 'org-legacy-directorate')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE committees ADD COLUMN IF NOT EXISTS org_node_id text REFERENCES org_nodes(id);
INSERT INTO org_nodes(id, name, node_type, parent_id)
SELECT 'org-committee-' || c.id, c.name, 'committee', 'org-legacy-venue'
FROM committees c
ON CONFLICT (id) DO NOTHING;
UPDATE committees SET org_node_id='org-committee-' || id WHERE org_node_id IS NULL;
ALTER TABLE committees ALTER COLUMN org_node_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS committees_org_node_unique ON committees(org_node_id);

WITH RECURSIVE tree(ancestor_id, descendant_id, depth) AS (
  SELECT id, id, 0 FROM org_nodes
  UNION ALL
  SELECT tree.ancestor_id, child.id, tree.depth + 1
  FROM tree JOIN org_nodes child ON child.parent_id=tree.descendant_id
)
INSERT INTO org_node_closure(ancestor_id, descendant_id, depth)
SELECT ancestor_id, descendant_id, depth FROM tree
ON CONFLICT (ancestor_id, descendant_id) DO NOTHING;

CREATE OR REPLACE FUNCTION amana_add_org_node_path() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    INSERT INTO org_node_closure(ancestor_id, descendant_id, depth)
    SELECT ancestor_id, NEW.id, depth + 1
      FROM org_node_closure
     WHERE descendant_id=NEW.parent_id;
  END IF;
  INSERT INTO org_node_closure(ancestor_id, descendant_id, depth)
  VALUES (NEW.id, NEW.id, 0);
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS org_nodes_add_path ON org_nodes;
CREATE TRIGGER org_nodes_add_path
  AFTER INSERT ON org_nodes
  FOR EACH ROW EXECUTE FUNCTION amana_add_org_node_path();

CREATE TABLE IF NOT EXISTS exam_venue_assignments (
  exam_id text NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  venue_node_id text NOT NULL REFERENCES org_nodes(id) ON DELETE CASCADE,
  assigned_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (exam_id, venue_node_id)
);
INSERT INTO exam_venue_assignments(exam_id, venue_node_id)
SELECT DISTINCT c.exam_id, venue.parent_id
FROM committees c
JOIN org_nodes committee_node ON committee_node.id=c.org_node_id
JOIN org_nodes venue ON venue.id=committee_node.parent_id AND venue.node_type='exam_venue'
ON CONFLICT DO NOTHING;
INSERT INTO exam_venue_assignments(exam_id, venue_node_id)
SELECT e.id, 'org-legacy-venue' FROM exams e
WHERE NOT EXISTS (SELECT 1 FROM exam_venue_assignments a WHERE a.exam_id=e.id)
ON CONFLICT DO NOTHING;

ALTER TABLE users ADD COLUMN IF NOT EXISTS scope_node_id text REFERENCES org_nodes(id);
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check CHECK (
    role IN (
      'observer','committee_head','control','grader','admin','super_admin',
      'governorate_admin','directorate_admin','venue_admin'
    )
  );
UPDATE users
SET scope_node_id = coalesce(
  (SELECT c.org_node_id FROM committees c WHERE c.id=users.committee_id),
  'org-ministry-eg'
)
WHERE scope_node_id IS NULL;
ALTER TABLE users ALTER COLUMN scope_node_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS users_scope_node ON users(scope_node_id);

ALTER TABLE user_committee_assignments
  ADD COLUMN IF NOT EXISTS scope_node_id text REFERENCES org_nodes(id);
UPDATE user_committee_assignments a
SET scope_node_id=c.org_node_id
FROM committees c
WHERE c.id=a.committee_id AND a.scope_node_id IS NULL;
ALTER TABLE user_committee_assignments ALTER COLUMN scope_node_id SET NOT NULL;

ALTER TABLE sheets ADD COLUMN IF NOT EXISTS committee_id text REFERENCES committees(id);
UPDATE sheets s SET committee_id=b.committee_id
FROM bindings b WHERE b.sheet_id=s.id AND s.committee_id IS NULL;
CREATE INDEX IF NOT EXISTS sheets_committee ON sheets(committee_id, exam_id);
CREATE SEQUENCE IF NOT EXISTS sheet_serial_seq START WITH 100001;
SELECT setval('sheet_serial_seq', coalesce((SELECT max(serial::bigint) FROM sheets WHERE serial ~ '^[0-9]+$'), 100000), true);
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS committee_id text REFERENCES committees(id);
UPDATE receipts r SET committee_id=coalesce(s.committee_id,b.committee_id)
FROM sheets s LEFT JOIN bindings b ON b.sheet_id=s.id
WHERE s.id=r.sheet_id AND r.committee_id IS NULL;
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS scope_node_id text REFERENCES org_nodes(id);
UPDATE receipts r SET scope_node_id=c.org_node_id
FROM committees c WHERE c.id=r.committee_id AND r.scope_node_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sheets_id_committee_unique ON sheets(id, committee_id);
CREATE UNIQUE INDEX IF NOT EXISTS committees_id_org_node_unique ON committees(id, org_node_id);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='receipts_sheet_committee_fk' AND conrelid='receipts'::regclass) THEN
    ALTER TABLE receipts ADD CONSTRAINT receipts_sheet_committee_fk
      FOREIGN KEY (sheet_id, committee_id) REFERENCES sheets(id, committee_id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='receipts_committee_scope_fk' AND conrelid='receipts'::regclass) THEN
    ALTER TABLE receipts ADD CONSTRAINT receipts_committee_scope_fk
      FOREIGN KEY (committee_id, scope_node_id) REFERENCES committees(id, org_node_id);
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION amana_user_id() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('amana.user_id', true), '')
$$;
CREATE OR REPLACE FUNCTION amana_role() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('amana.role', true), '')
$$;
CREATE OR REPLACE FUNCTION amana_scope_node_id() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('amana.scope_node_id', true), '')
$$;
CREATE OR REPLACE FUNCTION amana_global_access() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    amana_role() IN ('super_admin','admin')
    OR current_setting('amana.system', true)='true',
    false
  )
$$;
CREATE OR REPLACE FUNCTION amana_scoped_staff() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(amana_role() IN (
    'governorate_admin','directorate_admin','venue_admin','control','grader'
  ), false)
$$;
CREATE OR REPLACE FUNCTION amana_node_in_scope(target_node_id text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    amana_global_access()
    OR (amana_scoped_staff() AND EXISTS (
      SELECT 1 FROM org_node_closure
      WHERE ancestor_id=amana_scope_node_id() AND descendant_id=target_node_id
    )),
    false
  )
$$;
CREATE OR REPLACE FUNCTION amana_exam_in_scope(target_exam_id text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    amana_global_access()
    OR (
      amana_role() IN ('observer','committee_head')
      AND EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN committees c ON c.id=a.committee_id
        WHERE a.user_id=amana_user_id() AND c.exam_id=target_exam_id
      )
    )
    OR (amana_scoped_staff() AND (
      EXISTS (
      SELECT 1 FROM exam_venue_assignments a
      JOIN org_node_closure path ON path.descendant_id=a.venue_node_id
      WHERE a.exam_id=target_exam_id AND path.ancestor_id=amana_scope_node_id()
      )
      OR EXISTS (
      SELECT 1 FROM committees c
      JOIN org_node_closure path ON path.descendant_id=c.org_node_id
      WHERE c.exam_id=target_exam_id AND path.ancestor_id=amana_scope_node_id()
      )
    )),
    false
  )
$$;
CREATE OR REPLACE FUNCTION amana_can_manage_user(target_role text, target_scope_node_id text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    amana_role()='super_admin'
    OR (amana_role()='admin' AND target_role IN ('observer','committee_head','control','grader'))
    OR (
      amana_node_in_scope(target_scope_node_id)
      AND CASE amana_role()
        WHEN 'governorate_admin' THEN target_role IN ('directorate_admin','venue_admin','observer','committee_head','control','grader')
        WHEN 'directorate_admin' THEN target_role IN ('venue_admin','observer','committee_head','control','grader')
        WHEN 'venue_admin' THEN target_role IN ('observer','committee_head','control','grader')
        ELSE false
      END
    ),
    false
  )
$$;
CREATE OR REPLACE FUNCTION amana_receipt_can_access(target_sheet_id text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM receipts r
    WHERE r.sheet_id=target_sheet_id
      AND r.token=nullif(current_setting('amana.receipt_token', true), '')
  )
$$;

ALTER TABLE org_nodes ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_nodes_read_scope ON org_nodes FOR SELECT USING (
  amana_global_access()
  OR (amana_scoped_staff() AND EXISTS (
    SELECT 1 FROM org_node_closure path
    WHERE (path.ancestor_id=amana_scope_node_id() AND path.descendant_id=org_nodes.id)
       OR (path.descendant_id=amana_scope_node_id() AND path.ancestor_id=org_nodes.id)
  ))
);
ALTER TABLE org_node_closure ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_node_closure_read_scope ON org_node_closure FOR SELECT USING (
  amana_global_access()
  OR (amana_scoped_staff() AND (
    ancestor_id=amana_scope_node_id() OR descendant_id=amana_scope_node_id()
  ))
);
CREATE POLICY org_nodes_insert_scope ON org_nodes FOR INSERT WITH CHECK (
  amana_global_access()
  OR (
    (parent_id=amana_scope_node_id()
      AND (
        (amana_role()='governorate_admin' AND node_type='education_directorate')
        OR (amana_role()='directorate_admin' AND node_type='exam_venue')
      ))
    OR (node_type='committee' AND amana_role() IN ('governorate_admin','directorate_admin','venue_admin')
      AND amana_node_in_scope(parent_id))
  )
);
CREATE POLICY org_nodes_update_scope ON org_nodes FOR UPDATE
  USING (amana_global_access()) WITH CHECK (amana_global_access());
CREATE POLICY org_nodes_delete_scope ON org_nodes FOR DELETE USING (amana_global_access());

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_read_scope ON users FOR SELECT USING (
  id=amana_user_id()
  OR amana_global_access()
  OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_node_in_scope(scope_node_id))
  OR username=nullif(current_setting('amana.login_username', true), '')
);
CREATE POLICY users_insert_scope ON users FOR INSERT WITH CHECK (
  amana_can_manage_user(role, scope_node_id)
);
CREATE POLICY users_update_scope ON users FOR UPDATE
  USING (id=amana_user_id() OR amana_global_access()
    OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_node_in_scope(scope_node_id)))
  WITH CHECK (id=amana_user_id() OR amana_global_access() OR amana_can_manage_user(role, scope_node_id));
CREATE POLICY users_delete_scope ON users FOR DELETE USING (amana_global_access());

ALTER TABLE user_committee_assignments ENABLE ROW LEVEL SECURITY;
CREATE POLICY assignments_read_scope ON user_committee_assignments FOR SELECT USING (
  user_id=amana_user_id()
  OR amana_global_access()
  OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_node_in_scope(scope_node_id))
);
CREATE POLICY assignments_write_scope ON user_committee_assignments FOR INSERT WITH CHECK (
  amana_global_access()
  OR (
    amana_node_in_scope(scope_node_id)
    AND EXISTS (
      SELECT 1 FROM users target
      WHERE target.id=user_committee_assignments.user_id
        AND amana_can_manage_user(target.role, target.scope_node_id)
    )
  )
);
CREATE POLICY assignments_delete_scope ON user_committee_assignments FOR DELETE USING (
  amana_global_access()
  OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_node_in_scope(scope_node_id))
);

ALTER TABLE exam_venue_assignments ENABLE ROW LEVEL SECURITY;
CREATE POLICY exam_venues_scope_all ON exam_venue_assignments FOR ALL
  USING (amana_global_access()
    OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_node_in_scope(venue_node_id)))
  WITH CHECK (amana_global_access());

ALTER TABLE committees ENABLE ROW LEVEL SECURITY;
CREATE POLICY committees_read_scope ON committees FOR SELECT USING (
  amana_global_access()
  OR (amana_scoped_staff() AND amana_node_in_scope(org_node_id))
  OR EXISTS (
    SELECT 1 FROM receipts r
    WHERE r.token=nullif(current_setting('amana.receipt_token', true), '')
      AND r.committee_id=committees.id
  )
  OR EXISTS (
    SELECT 1 FROM user_committee_assignments a
    WHERE a.user_id=amana_user_id() AND a.committee_id=committees.id
  )
);
CREATE POLICY committees_write_scope ON committees FOR INSERT WITH CHECK (
  amana_global_access()
  OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_node_in_scope(org_node_id))
);
CREATE POLICY committees_update_scope ON committees FOR UPDATE
  USING (amana_global_access()
    OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_node_in_scope(org_node_id)))
  WITH CHECK (amana_global_access()
    OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_node_in_scope(org_node_id)));
CREATE POLICY committees_delete_scope ON committees FOR DELETE USING (amana_global_access());

ALTER TABLE exams ENABLE ROW LEVEL SECURITY;
CREATE POLICY exams_read_scope ON exams FOR SELECT USING (
  amana_exam_in_scope(id)
  OR EXISTS (
    SELECT 1 FROM receipts r
    JOIN sheets s ON s.id=r.sheet_id
    WHERE r.token=nullif(current_setting('amana.receipt_token', true), '')
      AND s.exam_id=exams.id
  )
);
CREATE POLICY exams_write_global ON exams FOR ALL USING (amana_global_access()) WITH CHECK (amana_global_access());

ALTER TABLE sheets ENABLE ROW LEVEL SECURITY;
CREATE POLICY sheets_read_scope ON sheets FOR SELECT USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM user_committee_assignments a
    WHERE a.user_id=amana_user_id() AND a.committee_id=sheets.committee_id
  )
  OR (committee_id IS NOT NULL AND amana_scoped_staff()
    AND amana_node_in_scope((SELECT c.org_node_id FROM committees c WHERE c.id=sheets.committee_id)))
  OR amana_receipt_can_access(id)
);
CREATE POLICY sheets_insert_scope ON sheets FOR INSERT WITH CHECK (
  amana_global_access()
  OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin')
    AND committee_id IS NOT NULL
    AND amana_node_in_scope((SELECT c.org_node_id FROM committees c WHERE c.id=sheets.committee_id)))
);
CREATE POLICY sheets_update_scope ON sheets FOR UPDATE
  USING (
    amana_global_access()
    OR EXISTS (SELECT 1 FROM user_committee_assignments a WHERE a.user_id=amana_user_id() AND a.committee_id=sheets.committee_id)
    OR (amana_role() IN ('control','grader') AND committee_id IS NOT NULL
      AND amana_node_in_scope((SELECT c.org_node_id FROM committees c WHERE c.id=sheets.committee_id)))
  )
  WITH CHECK (
    amana_global_access()
    OR EXISTS (SELECT 1 FROM user_committee_assignments a WHERE a.user_id=amana_user_id() AND a.committee_id=sheets.committee_id)
    OR (amana_role() IN ('control','grader') AND committee_id IS NOT NULL
      AND amana_node_in_scope((SELECT c.org_node_id FROM committees c WHERE c.id=sheets.committee_id)))
  );
CREATE POLICY sheets_delete_global ON sheets FOR DELETE USING (amana_global_access());

ALTER TABLE bindings ENABLE ROW LEVEL SECURITY;
CREATE POLICY bindings_read_scope ON bindings FOR SELECT
  USING (
    amana_global_access()
    OR amana_receipt_can_access(sheet_id)
    OR EXISTS (
      SELECT 1 FROM user_committee_assignments a
      WHERE a.user_id=amana_user_id() AND a.committee_id=bindings.committee_id
    )
    OR EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=bindings.committee_id AND amana_scoped_staff() AND amana_node_in_scope(c.org_node_id)
    )
  );
CREATE POLICY bindings_insert_scope ON bindings FOR INSERT WITH CHECK (
    observer_id=amana_user_id()
    AND amana_role() IN ('observer','committee_head')
    AND EXISTS (
      SELECT 1 FROM user_committee_assignments a
      WHERE a.user_id=amana_user_id() AND a.committee_id=bindings.committee_id
    )
    AND EXISTS (
      SELECT 1 FROM sheets s
      WHERE s.id=bindings.sheet_id AND s.committee_id=bindings.committee_id
    )
);

ALTER TABLE custody_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY custody_events_read_scope ON custody_events FOR SELECT
  USING (
    amana_global_access()
    OR amana_receipt_can_access(sheet_id)
    OR EXISTS (
      SELECT 1 FROM user_committee_assignments a
      WHERE a.user_id=amana_user_id() AND a.committee_id=custody_events.committee_id
    )
    OR EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=custody_events.committee_id AND amana_scoped_staff() AND amana_node_in_scope(c.org_node_id)
    )
  );
CREATE POLICY custody_events_insert_scope ON custody_events FOR INSERT WITH CHECK (
    actor_id=amana_user_id()
    AND (
      (stage IN ('bound','committee_submit') AND amana_role() IN ('observer','committee_head')
       AND EXISTS (
         SELECT 1 FROM user_committee_assignments a
         WHERE a.user_id=amana_user_id() AND a.committee_id=custody_events.committee_id
       ))
      OR (stage='control_receive' AND amana_role()='control' AND amana_node_in_scope(
        (SELECT c.org_node_id FROM committees c WHERE c.id=custody_events.committee_id)))
      OR (stage='grading_receive' AND amana_role()='grader' AND amana_node_in_scope(
        (SELECT c.org_node_id FROM committees c WHERE c.id=custody_events.committee_id)))
    )
    AND EXISTS (
      SELECT 1 FROM sheets s
      WHERE s.id=custody_events.sheet_id AND s.exam_id=custody_events.exam_id
        AND s.committee_id=custody_events.committee_id
    )
);

ALTER TABLE flags ENABLE ROW LEVEL SECURITY;
CREATE POLICY flags_read_scope ON flags FOR SELECT USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM user_committee_assignments a
    WHERE a.user_id=amana_user_id() AND a.committee_id=flags.committee_id
  )
  OR (amana_scoped_staff() AND EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=flags.committee_id AND amana_node_in_scope(c.org_node_id)
  ))
);
CREATE POLICY flags_insert_scope ON flags FOR INSERT WITH CHECK (
  amana_global_access()
  OR (
    created_by=amana_user_id()
    AND (
      EXISTS (SELECT 1 FROM user_committee_assignments a
        WHERE a.user_id=amana_user_id() AND a.committee_id=flags.committee_id)
      OR (amana_scoped_staff() AND EXISTS (
        SELECT 1 FROM committees c
        WHERE c.id=flags.committee_id AND amana_node_in_scope(c.org_node_id)
      ))
      OR (committee_id IS NULL AND amana_role() IN ('control','grader') AND amana_exam_in_scope(exam_id))
    )
  )
);
CREATE POLICY flags_update_scope ON flags FOR UPDATE
  USING (
    amana_global_access()
    OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=flags.committee_id AND amana_node_in_scope(c.org_node_id)
    ))
  )
  WITH CHECK (
    amana_global_access()
    OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=flags.committee_id AND amana_node_in_scope(c.org_node_id)
    ))
  );
CREATE POLICY flags_delete_global ON flags FOR DELETE USING (amana_global_access());

ALTER TABLE sheet_layouts ENABLE ROW LEVEL SECURITY;
CREATE POLICY sheet_layouts_read_scope ON sheet_layouts FOR SELECT USING (amana_exam_in_scope(exam_id));
CREATE POLICY sheet_layouts_insert_scope ON sheet_layouts FOR INSERT WITH CHECK (
  amana_global_access()
  OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_exam_in_scope(exam_id))
);
CREATE POLICY sheet_layouts_update_scope ON sheet_layouts FOR UPDATE
  USING (amana_global_access() OR (amana_role()='control' AND amana_exam_in_scope(exam_id)))
  WITH CHECK (amana_global_access() OR (amana_role()='control' AND amana_exam_in_scope(exam_id)));
CREATE POLICY sheet_layouts_delete_global ON sheet_layouts FOR DELETE USING (amana_global_access());
ALTER TABLE sheet_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY sheet_templates_read_scope ON sheet_templates FOR SELECT
  USING (created_by=amana_user_id() OR amana_exam_in_scope(exam_id));
CREATE POLICY sheet_templates_insert_scope ON sheet_templates FOR INSERT WITH CHECK (
  amana_global_access()
  OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_exam_in_scope(exam_id))
);
CREATE POLICY sheet_templates_update_scope ON sheet_templates FOR UPDATE
  USING (amana_global_access() OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_exam_in_scope(exam_id)))
  WITH CHECK (amana_global_access() OR (amana_role() IN ('governorate_admin','directorate_admin','venue_admin') AND amana_exam_in_scope(exam_id)));
CREATE POLICY sheet_templates_delete_global ON sheet_templates FOR DELETE USING (amana_global_access());

ALTER TABLE committee_closures ENABLE ROW LEVEL SECURITY;
CREATE POLICY closures_read_scope ON committee_closures FOR SELECT USING (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM user_committee_assignments a
    WHERE a.user_id=amana_user_id() AND a.committee_id=committee_closures.committee_id
  )
  OR (amana_scoped_staff() AND EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=committee_closures.committee_id AND amana_node_in_scope(c.org_node_id)
  ))
);
CREATE POLICY closures_insert_scope ON committee_closures FOR INSERT WITH CHECK (
  closed_by=amana_user_id()
  AND amana_role() IN ('observer','committee_head')
  AND EXISTS (
    SELECT 1 FROM user_committee_assignments a
    WHERE a.user_id=amana_user_id() AND a.committee_id=committee_closures.committee_id
  )
);

ALTER TABLE fingerprints ENABLE ROW LEVEL SECURITY;
CREATE POLICY fingerprints_read_scope ON fingerprints FOR SELECT USING (
  amana_global_access() OR EXISTS (SELECT 1 FROM sheets s WHERE s.id=fingerprints.sheet_id)
);
CREATE POLICY fingerprints_insert_scope ON fingerprints FOR INSERT WITH CHECK (
  EXISTS (
    SELECT 1 FROM sheets s
    WHERE s.id=fingerprints.sheet_id
      AND (
        (stage IN ('bound','committee_submit') AND amana_role() IN ('observer','committee_head')
          AND EXISTS (SELECT 1 FROM user_committee_assignments a
            WHERE a.user_id=amana_user_id() AND a.committee_id=s.committee_id))
        OR (stage='control_receive' AND amana_role()='control')
        OR (stage='grading_receive' AND amana_role()='grader')
      )
  )
);

ALTER TABLE grades ENABLE ROW LEVEL SECURITY;
CREATE POLICY grades_read_scope ON grades FOR SELECT
  USING (amana_global_access() OR EXISTS (SELECT 1 FROM sheets s WHERE s.id=grades.sheet_id));
CREATE POLICY grades_insert_scope ON grades FOR INSERT WITH CHECK (
  amana_global_access()
  OR (amana_role()='grader' AND EXISTS (SELECT 1 FROM sheets s WHERE s.id=grades.sheet_id))
);
CREATE POLICY grades_update_scope ON grades FOR UPDATE
  USING (amana_global_access() OR (amana_role()='grader' AND EXISTS (SELECT 1 FROM sheets s WHERE s.id=grades.sheet_id)))
  WITH CHECK (amana_global_access() OR (amana_role()='grader' AND EXISTS (SELECT 1 FROM sheets s WHERE s.id=grades.sheet_id)));
CREATE POLICY grades_delete_global ON grades FOR DELETE USING (amana_global_access());

ALTER TABLE receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY receipts_read_scope ON receipts FOR SELECT USING (
  amana_global_access()
  OR token=nullif(current_setting('amana.receipt_token', true), '')
  OR EXISTS (SELECT 1 FROM user_committee_assignments a WHERE a.user_id=amana_user_id() AND a.committee_id=receipts.committee_id)
  OR (amana_scoped_staff() AND amana_node_in_scope(scope_node_id))
);
CREATE POLICY receipts_insert_scope ON receipts FOR INSERT WITH CHECK (
  amana_role() IN ('observer','committee_head')
  AND EXISTS (
    SELECT 1 FROM user_committee_assignments a
    WHERE a.user_id=amana_user_id() AND a.committee_id=receipts.committee_id
      AND a.scope_node_id=receipts.scope_node_id
  )
);

ALTER TABLE images ENABLE ROW LEVEL SECURITY;
CREATE POLICY images_read_scope ON images FOR SELECT USING (
  amana_global_access()
  OR amana_receipt_can_access((SELECT f.sheet_id FROM fingerprints f WHERE f.image_ref=images.id))
  OR EXISTS (SELECT 1 FROM fingerprints f WHERE f.image_ref=images.id)
);
CREATE POLICY images_insert_scope ON images FOR INSERT WITH CHECK (
  amana_global_access()
  OR (amana_role() IN ('observer','committee_head') AND EXISTS (
    SELECT 1 FROM user_committee_assignments WHERE user_id=amana_user_id()
  ))
  OR (amana_role() IN ('control','grader') AND amana_scope_node_id() IS NOT NULL)
);
CREATE POLICY images_delete_global ON images FOR DELETE USING (amana_global_access());

CREATE OR REPLACE FUNCTION amana_prevent_self_role_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.id=amana_user_id() AND NOT amana_global_access()
     AND (NEW.role IS DISTINCT FROM OLD.role OR NEW.scope_node_id IS DISTINCT FROM OLD.scope_node_id
       OR NEW.username IS DISTINCT FROM OLD.username OR NEW.committee_id IS DISTINCT FROM OLD.committee_id
       OR NEW.exam_id IS DISTINCT FROM OLD.exam_id) THEN
    RAISE EXCEPTION 'users cannot change their own role or scope';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER users_prevent_self_role_change
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION amana_prevent_self_role_change();

ALTER TABLE org_nodes FORCE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
ALTER TABLE user_committee_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE exam_venue_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE committees FORCE ROW LEVEL SECURITY;
ALTER TABLE exams FORCE ROW LEVEL SECURITY;
ALTER TABLE sheets FORCE ROW LEVEL SECURITY;
ALTER TABLE bindings FORCE ROW LEVEL SECURITY;
ALTER TABLE custody_events FORCE ROW LEVEL SECURITY;
ALTER TABLE flags FORCE ROW LEVEL SECURITY;
ALTER TABLE sheet_layouts FORCE ROW LEVEL SECURITY;
ALTER TABLE sheet_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE committee_closures FORCE ROW LEVEL SECURITY;
ALTER TABLE fingerprints FORCE ROW LEVEL SECURITY;
ALTER TABLE grades FORCE ROW LEVEL SECURITY;
ALTER TABLE receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE images FORCE ROW LEVEL SECURITY;
