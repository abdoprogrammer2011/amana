CREATE TABLE IF NOT EXISTS exam_committees (
  exam_id text NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  committee_id text NOT NULL REFERENCES committees(id) ON DELETE CASCADE,
  expected_students int CHECK (expected_students BETWEEN 0 AND 10000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (exam_id, committee_id)
);

INSERT INTO exam_committees(exam_id, committee_id, expected_students)
SELECT e.id, c.id, c.expected_students
FROM exams e CROSS JOIN committees c
ON CONFLICT (exam_id, committee_id) DO NOTHING;

ALTER TABLE exam_committees ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS exam_committees_scope_read ON exam_committees;
DROP POLICY IF EXISTS exam_committees_scope_insert ON exam_committees;
CREATE POLICY exam_committees_scope_read ON exam_committees FOR SELECT USING (
  amana_global_access()
  OR (
    amana_role() IN ('observer','committee_head')
    AND EXISTS (
      SELECT 1 FROM user_committee_assignments a
      JOIN users u ON u.id=a.user_id
      WHERE a.user_id=amana_user_id()
        AND a.committee_id=exam_committees.committee_id
        AND u.exam_id=exam_committees.exam_id
    )
  )
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=exam_committees.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
CREATE POLICY exam_committees_scope_insert ON exam_committees FOR INSERT WITH CHECK (
  amana_global_access()
  OR EXISTS (
    SELECT 1 FROM committees c
    WHERE c.id=exam_committees.committee_id
      AND amana_node_in_scope(c.org_node_id)
  )
);
ALTER TABLE exam_committees FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION amana_exam_in_scope(target_exam_id text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    amana_global_access()
    OR (
      amana_role() IN ('observer','committee_head')
      AND EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN users u ON u.id=a.user_id
        JOIN exam_committees ec ON ec.committee_id=a.committee_id
        WHERE a.user_id=amana_user_id()
          AND ec.exam_id=target_exam_id
          AND u.exam_id=target_exam_id
      )
    )
    OR (amana_scoped_staff() AND (
      EXISTS (
        SELECT 1 FROM exam_venue_assignments a
        JOIN org_node_closure path ON path.descendant_id=a.venue_node_id
        WHERE a.exam_id=target_exam_id AND path.ancestor_id=amana_scope_node_id()
      )
      OR EXISTS (
        SELECT 1 FROM exam_committees ec
        JOIN committees c ON c.id=ec.committee_id
        JOIN org_node_closure path ON path.descendant_id=c.org_node_id
        WHERE ec.exam_id=target_exam_id AND path.ancestor_id=amana_scope_node_id()
      )
    )),
    false
  )
$$;

CREATE OR REPLACE FUNCTION amana_attach_committee_to_all_exams() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  INSERT INTO exam_committees(exam_id, committee_id, expected_students)
  SELECT e.id, NEW.id, NEW.expected_students
  FROM exams e
  ON CONFLICT (exam_id, committee_id) DO NOTHING;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS committees_attach_to_all_exams ON committees;
CREATE TRIGGER committees_attach_to_all_exams
  AFTER INSERT ON committees
  FOR EACH ROW EXECUTE FUNCTION amana_attach_committee_to_all_exams();

CREATE OR REPLACE FUNCTION amana_attach_committees_to_new_exam() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  INSERT INTO exam_committees(exam_id, committee_id, expected_students)
  SELECT NEW.id, c.id, c.expected_students
  FROM committees c
  ON CONFLICT (exam_id, committee_id) DO NOTHING;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS exams_attach_committees ON exams;
CREATE TRIGGER exams_attach_committees
  AFTER INSERT ON exams
  FOR EACH ROW EXECUTE FUNCTION amana_attach_committees_to_new_exam();

ALTER TABLE committee_serial_ranges DROP CONSTRAINT IF EXISTS committee_serial_ranges_pkey;
ALTER TABLE committee_serial_ranges ADD PRIMARY KEY (exam_id, committee_id);
ALTER TABLE committee_serial_ranges DROP CONSTRAINT IF EXISTS committee_serial_ranges_exam_id_committee_id_key;
INSERT INTO committee_serial_ranges(committee_id, exam_id)
SELECT committee_id, exam_id FROM exam_committees
ON CONFLICT (exam_id, committee_id) DO NOTHING;

CREATE OR REPLACE FUNCTION amana_create_committee_exam_serial_range() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  INSERT INTO committee_serial_ranges(committee_id, exam_id)
  VALUES (NEW.committee_id, NEW.exam_id)
  ON CONFLICT (exam_id, committee_id) DO NOTHING;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS exam_committees_create_serial_range ON exam_committees;
CREATE TRIGGER exam_committees_create_serial_range
  AFTER INSERT ON exam_committees
  FOR EACH ROW EXECUTE FUNCTION amana_create_committee_exam_serial_range();

ALTER TABLE committee_distribution_events
  DROP CONSTRAINT IF EXISTS committee_distribution_events_committee_id_exam_id_fkey;
ALTER TABLE committee_distribution_events
  DROP CONSTRAINT IF EXISTS committee_distribution_events_committee_id_request_id_key;
ALTER TABLE committee_distribution_events
  DROP CONSTRAINT IF EXISTS committee_distribution_events_exam_committee_fkey;
ALTER TABLE committee_distribution_events
  DROP CONSTRAINT IF EXISTS committee_distribution_events_exam_request_unique;
ALTER TABLE committee_distribution_events
  ADD CONSTRAINT committee_distribution_events_exam_committee_fkey
  FOREIGN KEY (exam_id, committee_id) REFERENCES exam_committees(exam_id, committee_id) ON DELETE CASCADE;
ALTER TABLE committee_distribution_events
  ADD CONSTRAINT committee_distribution_events_exam_request_unique UNIQUE (exam_id, committee_id, request_id);

ALTER TABLE committee_closures ADD COLUMN IF NOT EXISTS exam_id text;
UPDATE committee_closures cc
SET exam_id=c.exam_id
FROM committees c
WHERE cc.committee_id=c.id AND cc.exam_id IS NULL;
ALTER TABLE committee_closures ALTER COLUMN exam_id SET NOT NULL;
ALTER TABLE committee_closures DROP CONSTRAINT IF EXISTS committee_closures_pkey;
ALTER TABLE committee_closures DROP CONSTRAINT IF EXISTS committee_closures_exam_committee_fkey;
ALTER TABLE committee_closures ADD PRIMARY KEY (exam_id, committee_id);
ALTER TABLE committee_closures
  ADD CONSTRAINT committee_closures_exam_committee_fkey
  FOREIGN KEY (exam_id, committee_id) REFERENCES exam_committees(exam_id, committee_id) ON DELETE CASCADE;

DROP POLICY IF EXISTS closures_read_scope ON committee_closures;
DROP POLICY IF EXISTS closures_insert_scope ON committee_closures;
CREATE POLICY closures_read_scope ON committee_closures FOR SELECT USING (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND (
      EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN users u ON u.id=a.user_id
        WHERE a.user_id=amana_user_id()
          AND a.committee_id=committee_closures.committee_id
          AND u.exam_id=committee_closures.exam_id
      )
      OR (amana_scoped_staff() AND EXISTS (
        SELECT 1 FROM committees c
        WHERE c.id=committee_closures.committee_id AND amana_node_in_scope(c.org_node_id)
      ))
    )
  )
);
CREATE POLICY closures_insert_scope ON committee_closures FOR INSERT WITH CHECK (
  closed_by=amana_user_id()
  AND amana_role() IN ('observer','committee_head')
  AND amana_exam_in_scope(exam_id)
  AND EXISTS (
    SELECT 1 FROM user_committee_assignments a
    JOIN users u ON u.id=a.user_id
    WHERE a.user_id=amana_user_id()
      AND a.committee_id=committee_closures.committee_id
      AND u.exam_id=committee_closures.exam_id
  )
);

DROP INDEX IF EXISTS training_session_one_active;
CREATE UNIQUE INDEX training_session_one_active
  ON training_sessions(exam_id, committee_id) WHERE active;

CREATE OR REPLACE FUNCTION refresh_exam_committee_summary(target_exam_id text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE affected integer;
BEGIN
  DELETE FROM exam_committee_summary
  WHERE target_exam_id IS NULL OR exam_id=target_exam_id;
  INSERT INTO exam_committee_summary(
    exam_id,committee_id,printed,distributed,bound,submitted,
    received_control,received_grading,open_flags,refreshed_at
  )
  SELECT ec.exam_id, ec.committee_id,
         coalesce(s.printed,0),
         coalesce(d.distributed,0),
         coalesce(b.bound,0),
         coalesce(u.submitted,0),
         coalesce(u.received_control,0),
         coalesce(u.received_grading,0),
         coalesce(f.open_flags,0),
         now()
  FROM exam_committees ec
  JOIN committees c ON c.id=ec.committee_id
  LEFT JOIN (
    SELECT exam_id,committee_id,count(*)::int AS printed
    FROM sheets GROUP BY exam_id,committee_id
  ) s ON s.exam_id=ec.exam_id AND s.committee_id=ec.committee_id
  LEFT JOIN (
    SELECT exam_id,committee_id,sum(quantity)::int AS distributed
    FROM committee_distribution_events GROUP BY exam_id,committee_id
  ) d ON d.exam_id=ec.exam_id AND d.committee_id=ec.committee_id
  LEFT JOIN (
    SELECT s.exam_id,b.committee_id,count(*)::int AS bound
    FROM bindings b JOIN sheets s ON s.id=b.sheet_id
    GROUP BY s.exam_id,b.committee_id
  ) b ON b.exam_id=ec.exam_id AND b.committee_id=ec.committee_id
  LEFT JOIN (
    SELECT exam_id,committee_id,
      count(DISTINCT sheet_id) FILTER (WHERE stage='committee_submit')::int AS submitted,
      count(DISTINCT sheet_id) FILTER (WHERE stage='control_receive' AND payload->>'result'='match')::int AS received_control,
      count(DISTINCT sheet_id) FILTER (WHERE stage='grading_receive' AND payload->>'result'='match')::int AS received_grading
    FROM custody_events GROUP BY exam_id,committee_id
  ) u ON u.exam_id=ec.exam_id AND u.committee_id=ec.committee_id
  LEFT JOIN (
    SELECT exam_id,committee_id,count(*)::int AS open_flags
    FROM flags WHERE status='open' GROUP BY exam_id,committee_id
  ) f ON f.exam_id=ec.exam_id AND f.committee_id=ec.committee_id
  WHERE target_exam_id IS NULL OR ec.exam_id=target_exam_id;
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN affected;
END
$$;

SELECT refresh_exam_committee_summary(NULL);

DROP POLICY IF EXISTS distribution_events_read_scope ON committee_distribution_events;
DROP POLICY IF EXISTS distribution_events_insert_scope ON committee_distribution_events;
CREATE POLICY distribution_events_read_scope ON committee_distribution_events FOR SELECT USING (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=committee_distribution_events.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
);
CREATE POLICY distribution_events_insert_scope ON committee_distribution_events FOR INSERT WITH CHECK (
  amana_exam_in_scope(exam_id)
  AND (
    amana_global_access()
    OR EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=committee_distribution_events.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
  AND (current_setting('amana.system', true)='true' OR distributed_by=amana_user_id())
);

DROP POLICY IF EXISTS sheets_read_scope ON sheets;
DROP POLICY IF EXISTS sheets_insert_scope ON sheets;
DROP POLICY IF EXISTS sheets_update_scope ON sheets;
CREATE POLICY sheets_read_scope ON sheets FOR SELECT USING (
  amana_global_access()
  OR amana_receipt_can_access(id)
  OR (
    amana_exam_in_scope(exam_id)
    AND (
      EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN users u ON u.id=a.user_id
        WHERE a.user_id=amana_user_id()
          AND a.committee_id=sheets.committee_id
          AND u.exam_id=sheets.exam_id
      )
      OR (committee_id IS NOT NULL AND amana_scoped_staff()
        AND amana_node_in_scope((SELECT c.org_node_id FROM committees c WHERE c.id=sheets.committee_id)))
    )
  )
);
CREATE POLICY sheets_insert_scope ON sheets FOR INSERT WITH CHECK (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND amana_role() IN ('governorate_admin','directorate_admin','venue_admin')
    AND committee_id IS NOT NULL
    AND amana_node_in_scope((SELECT c.org_node_id FROM committees c WHERE c.id=sheets.committee_id))
  )
);
CREATE POLICY sheets_update_scope ON sheets FOR UPDATE
USING (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND (
      EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN users u ON u.id=a.user_id
        WHERE a.user_id=amana_user_id()
          AND a.committee_id=sheets.committee_id
          AND u.exam_id=sheets.exam_id
      )
      OR (amana_role() IN ('control','grader') AND committee_id IS NOT NULL
        AND amana_node_in_scope((SELECT c.org_node_id FROM committees c WHERE c.id=sheets.committee_id)))
    )
  )
)
WITH CHECK (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND (
      EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN users u ON u.id=a.user_id
        WHERE a.user_id=amana_user_id()
          AND a.committee_id=sheets.committee_id
          AND u.exam_id=sheets.exam_id
      )
      OR (amana_role() IN ('control','grader') AND committee_id IS NOT NULL
        AND amana_node_in_scope((SELECT c.org_node_id FROM committees c WHERE c.id=sheets.committee_id)))
    )
  )
);

DROP POLICY IF EXISTS bindings_read_scope ON bindings;
DROP POLICY IF EXISTS bindings_insert_scope ON bindings;
CREATE POLICY bindings_read_scope ON bindings FOR SELECT USING (
  amana_global_access()
  OR amana_receipt_can_access(sheet_id)
  OR (
    amana_exam_in_scope((SELECT s.exam_id FROM sheets s WHERE s.id=bindings.sheet_id))
    AND (
      EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN users u ON u.id=a.user_id
        JOIN sheets s ON s.id=bindings.sheet_id
        WHERE a.user_id=amana_user_id()
          AND a.committee_id=bindings.committee_id
          AND u.exam_id=s.exam_id
      )
      OR EXISTS (
        SELECT 1 FROM committees c
        JOIN sheets s ON s.id=bindings.sheet_id
        WHERE c.id=bindings.committee_id AND amana_scoped_staff()
          AND amana_node_in_scope(c.org_node_id)
          AND amana_exam_in_scope(s.exam_id)
      )
    )
  )
);
CREATE POLICY bindings_insert_scope ON bindings FOR INSERT WITH CHECK (
  observer_id=amana_user_id()
  AND amana_role() IN ('observer','committee_head')
  AND EXISTS (
    SELECT 1 FROM sheets s
    WHERE s.id=bindings.sheet_id AND s.committee_id=bindings.committee_id
      AND amana_exam_in_scope(s.exam_id)
      AND EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN users u ON u.id=a.user_id
        WHERE a.user_id=amana_user_id()
          AND a.committee_id=bindings.committee_id
          AND u.exam_id=s.exam_id
      )
  )
);

DROP POLICY IF EXISTS custody_events_read_scope ON custody_events;
DROP POLICY IF EXISTS custody_events_insert_scope ON custody_events;
CREATE POLICY custody_events_read_scope ON custody_events FOR SELECT USING (
  amana_global_access()
  OR amana_receipt_can_access(sheet_id)
  OR (
    amana_exam_in_scope(exam_id)
    AND (
      EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN users u ON u.id=a.user_id
        WHERE a.user_id=amana_user_id()
          AND a.committee_id=custody_events.committee_id
          AND u.exam_id=custody_events.exam_id
      )
      OR EXISTS (
        SELECT 1 FROM committees c
        WHERE c.id=custody_events.committee_id AND amana_scoped_staff()
          AND amana_node_in_scope(c.org_node_id)
      )
    )
  )
);
CREATE POLICY custody_events_insert_scope ON custody_events FOR INSERT WITH CHECK (
  actor_id=amana_user_id()
  AND amana_exam_in_scope(exam_id)
  AND (
    (stage IN ('bound','committee_submit') AND amana_role() IN ('observer','committee_head')
      AND EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN users u ON u.id=a.user_id
        WHERE a.user_id=amana_user_id()
          AND a.committee_id=custody_events.committee_id
          AND u.exam_id=custody_events.exam_id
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

DROP POLICY IF EXISTS flags_read_scope ON flags;
DROP POLICY IF EXISTS flags_insert_scope ON flags;
DROP POLICY IF EXISTS flags_update_scope ON flags;
CREATE POLICY flags_read_scope ON flags FOR SELECT USING (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND (
      EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN users u ON u.id=a.user_id
        WHERE a.user_id=amana_user_id()
          AND a.committee_id=flags.committee_id
          AND u.exam_id=flags.exam_id
      )
      OR (amana_scoped_staff() AND EXISTS (
        SELECT 1 FROM committees c WHERE c.id=flags.committee_id AND amana_node_in_scope(c.org_node_id)
      ))
    )
  )
);
CREATE POLICY flags_insert_scope ON flags FOR INSERT WITH CHECK (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND created_by=amana_user_id()
    AND (
      EXISTS (
        SELECT 1 FROM user_committee_assignments a
        JOIN users u ON u.id=a.user_id
        WHERE a.user_id=amana_user_id()
          AND a.committee_id=flags.committee_id
          AND u.exam_id=flags.exam_id
      )
      OR (amana_scoped_staff() AND EXISTS (
        SELECT 1 FROM committees c WHERE c.id=flags.committee_id AND amana_node_in_scope(c.org_node_id)
      ))
      OR (committee_id IS NULL AND amana_role() IN ('control','grader'))
    )
  )
);
CREATE POLICY flags_update_scope ON flags FOR UPDATE
USING (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND amana_role() IN ('governorate_admin','directorate_admin','venue_admin')
    AND EXISTS (
      SELECT 1 FROM committees c WHERE c.id=flags.committee_id AND amana_node_in_scope(c.org_node_id)
    )
  )
)
WITH CHECK (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND amana_role() IN ('governorate_admin','directorate_admin','venue_admin')
    AND EXISTS (
      SELECT 1 FROM committees c WHERE c.id=flags.committee_id AND amana_node_in_scope(c.org_node_id)
    )
  )
);

DROP POLICY IF EXISTS receipts_read_scope ON receipts;
DROP POLICY IF EXISTS receipts_insert_scope ON receipts;
CREATE POLICY receipts_read_scope ON receipts FOR SELECT USING (
  amana_global_access()
  OR token=nullif(current_setting('amana.receipt_token', true), '')
  OR EXISTS (
    SELECT 1 FROM sheets s
    JOIN user_committee_assignments a ON a.committee_id=receipts.committee_id
    JOIN users u ON u.id=a.user_id
    WHERE s.id=receipts.sheet_id
      AND a.user_id=amana_user_id()
      AND u.exam_id=s.exam_id
  )
  OR (amana_scoped_staff() AND amana_node_in_scope(scope_node_id)
      AND amana_exam_in_scope((SELECT s.exam_id FROM sheets s WHERE s.id=receipts.sheet_id)))
);
CREATE POLICY receipts_insert_scope ON receipts FOR INSERT WITH CHECK (
  amana_role() IN ('observer','committee_head')
  AND EXISTS (
    SELECT 1 FROM sheets s
    JOIN user_committee_assignments a ON a.committee_id=receipts.committee_id
    JOIN users u ON u.id=a.user_id
    WHERE s.id=receipts.sheet_id
      AND a.user_id=amana_user_id()
      AND a.scope_node_id=receipts.scope_node_id
      AND u.exam_id=s.exam_id
  )
);

DROP POLICY IF EXISTS print_jobs_read_scope ON print_jobs;
DROP POLICY IF EXISTS print_jobs_insert_scope ON print_jobs;
DROP POLICY IF EXISTS print_jobs_update_scope ON print_jobs;
CREATE POLICY print_jobs_read_scope ON print_jobs FOR SELECT USING (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND (
      (committee_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM committees c WHERE c.id=print_jobs.committee_id AND amana_node_in_scope(c.org_node_id)
      ))
      OR (venue_node_id IS NOT NULL AND amana_node_in_scope(venue_node_id))
    )
  )
);
CREATE POLICY print_jobs_insert_scope ON print_jobs FOR INSERT WITH CHECK (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND (
      (committee_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM committees c WHERE c.id=print_jobs.committee_id AND amana_node_in_scope(c.org_node_id)
      ))
      OR (venue_node_id IS NOT NULL AND amana_node_in_scope(venue_node_id))
    )
  )
);
CREATE POLICY print_jobs_update_scope ON print_jobs FOR UPDATE
USING (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND (
      (committee_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM committees c WHERE c.id=print_jobs.committee_id AND amana_node_in_scope(c.org_node_id)
      ))
      OR (venue_node_id IS NOT NULL AND amana_node_in_scope(venue_node_id))
    )
  )
)
WITH CHECK (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND (
      (committee_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM committees c WHERE c.id=print_jobs.committee_id AND amana_node_in_scope(c.org_node_id)
      ))
      OR (venue_node_id IS NOT NULL AND amana_node_in_scope(venue_node_id))
    )
  )
);

DROP POLICY IF EXISTS exam_committee_summary_read_scope ON exam_committee_summary;
CREATE POLICY exam_committee_summary_read_scope ON exam_committee_summary FOR SELECT USING (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=exam_committee_summary.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
);

DROP POLICY IF EXISTS manual_entry_read_scope ON manual_entry_events;
DROP POLICY IF EXISTS manual_entry_insert_scope ON manual_entry_events;
CREATE POLICY manual_entry_read_scope ON manual_entry_events FOR SELECT USING (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=manual_entry_events.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
);
CREATE POLICY manual_entry_insert_scope ON manual_entry_events FOR INSERT WITH CHECK (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=manual_entry_events.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
);

DROP POLICY IF EXISTS training_read_scope ON training_sessions;
DROP POLICY IF EXISTS training_write_scope ON training_sessions;
CREATE POLICY training_read_scope ON training_sessions FOR SELECT USING (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=training_sessions.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
);
CREATE POLICY training_write_scope ON training_sessions FOR ALL
USING (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=training_sessions.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
)
WITH CHECK (
  amana_global_access()
  OR (
    amana_exam_in_scope(exam_id)
    AND EXISTS (
      SELECT 1 FROM committees c
      WHERE c.id=training_sessions.committee_id
        AND amana_node_in_scope(c.org_node_id)
    )
  )
);
