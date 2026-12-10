CREATE TABLE IF NOT EXISTS data_archives (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN (
    'exam_operations','training','user_account','committee','location','whole_exam'
  )),
  target_id text NOT NULL,
  target_label text NOT NULL,
  status text NOT NULL DEFAULT 'archived' CHECK (status IN ('archived','restored','purged')),
  reason text NOT NULL,
  counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload jsonb,
  created_by text NOT NULL,
  created_by_name text NOT NULL,
  created_by_role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  restored_by text,
  restored_by_name text,
  restored_at timestamptz,
  purged_by text,
  purged_by_name text,
  purged_at timestamptz
);
CREATE INDEX IF NOT EXISTS data_archives_status_created
  ON data_archives(status, created_at DESC);

CREATE TABLE IF NOT EXISTS data_archive_events (
  id text PRIMARY KEY,
  archive_id text NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('archived','restored','purged')),
  actor_id text NOT NULL,
  actor_name text NOT NULL,
  actor_role text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS data_archive_events_archive
  ON data_archive_events(archive_id, created_at);

CREATE TABLE IF NOT EXISTS data_archive_evidence (
  id text PRIMARY KEY,
  archive_id text NOT NULL,
  evidence_type text NOT NULL,
  event_id text NOT NULL,
  payload jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (archive_id, evidence_type, event_id)
);
CREATE INDEX IF NOT EXISTS data_archive_evidence_archive
  ON data_archive_evidence(archive_id, evidence_type, recorded_at);

ALTER TABLE data_archives ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_archives FORCE ROW LEVEL SECURITY;
ALTER TABLE data_archive_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_archive_events FORCE ROW LEVEL SECURITY;
ALTER TABLE data_archive_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_archive_evidence FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS data_archives_super_admin_read ON data_archives;
CREATE POLICY data_archives_super_admin_read ON data_archives
  FOR SELECT USING (amana_role() = 'super_admin');
DROP POLICY IF EXISTS data_archives_global_admin_insert ON data_archives;
CREATE POLICY data_archives_global_admin_insert ON data_archives
  FOR INSERT WITH CHECK (amana_role() IN ('admin','super_admin'));
DROP POLICY IF EXISTS data_archives_super_admin_update ON data_archives;
CREATE POLICY data_archives_super_admin_update ON data_archives
  FOR UPDATE USING (amana_role() = 'super_admin')
  WITH CHECK (amana_role() = 'super_admin');

DROP POLICY IF EXISTS data_archive_events_super_admin_read ON data_archive_events;
CREATE POLICY data_archive_events_super_admin_read ON data_archive_events
  FOR SELECT USING (amana_role() = 'super_admin');
DROP POLICY IF EXISTS data_archive_events_global_admin_insert ON data_archive_events;
CREATE POLICY data_archive_events_global_admin_insert ON data_archive_events
  FOR INSERT WITH CHECK (amana_role() IN ('admin','super_admin'));

DROP POLICY IF EXISTS data_archive_evidence_super_admin_read ON data_archive_evidence;
CREATE POLICY data_archive_evidence_super_admin_read ON data_archive_evidence
  FOR SELECT USING (amana_role() = 'super_admin');
DROP POLICY IF EXISTS data_archive_evidence_global_admin_insert ON data_archive_evidence;
CREATE POLICY data_archive_evidence_global_admin_insert ON data_archive_evidence
  FOR INSERT WITH CHECK (amana_role() IN ('admin','super_admin'));

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'bindings','fingerprints','receipts','committee_closures',
    'committee_distribution_events','print_jobs','print_artifacts',
    'exam_committee_summary','exam_committees',
    'committee_serial_ranges','exam_venue_assignments'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS data_archive_global_delete ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY data_archive_global_delete ON %I FOR DELETE USING (amana_role() IN (''admin'',''super_admin''))',
      table_name
    );
  END LOOP;
END
$$;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'bindings','fingerprints','custody_events','receipts',
    'committee_closures','exam_committee_summary'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS data_archive_global_insert ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY data_archive_global_insert ON %I FOR INSERT WITH CHECK (amana_role() IN (''admin'',''super_admin''))',
      table_name
    );
  END LOOP;
END
$$;

ALTER TABLE custody_events ALTER COLUMN exam_id DROP NOT NULL;
ALTER TABLE custody_events ALTER COLUMN sheet_id DROP NOT NULL;
ALTER TABLE custody_events DROP CONSTRAINT IF EXISTS custody_events_exam_id_fkey;
ALTER TABLE custody_events DROP CONSTRAINT IF EXISTS custody_events_sheet_id_fkey;
ALTER TABLE custody_events
  ADD CONSTRAINT custody_events_exam_id_fkey FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE SET NULL,
  ADD CONSTRAINT custody_events_sheet_id_fkey FOREIGN KEY (sheet_id) REFERENCES sheets(id) ON DELETE SET NULL;

DROP POLICY IF EXISTS data_archive_global_update ON custody_events;
CREATE POLICY data_archive_global_update ON custody_events
  FOR UPDATE USING (amana_role() IN ('admin','super_admin'))
  WITH CHECK (amana_role() IN ('admin','super_admin'));

ALTER TABLE manual_entry_events ALTER COLUMN exam_id DROP NOT NULL;
ALTER TABLE manual_entry_events ALTER COLUMN sheet_id DROP NOT NULL;
ALTER TABLE manual_entry_events ALTER COLUMN committee_id DROP NOT NULL;
ALTER TABLE manual_entry_events DROP CONSTRAINT IF EXISTS manual_entry_events_exam_id_fkey;
ALTER TABLE manual_entry_events DROP CONSTRAINT IF EXISTS manual_entry_events_sheet_id_fkey;
ALTER TABLE manual_entry_events DROP CONSTRAINT IF EXISTS manual_entry_events_committee_id_fkey;
ALTER TABLE manual_entry_events
  ADD CONSTRAINT manual_entry_events_exam_id_fkey FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE SET NULL,
  ADD CONSTRAINT manual_entry_events_sheet_id_fkey FOREIGN KEY (sheet_id) REFERENCES sheets(id) ON DELETE SET NULL,
  ADD CONSTRAINT manual_entry_events_committee_id_fkey FOREIGN KEY (committee_id) REFERENCES committees(id) ON DELETE SET NULL;

DROP POLICY IF EXISTS data_archive_global_update ON manual_entry_events;
CREATE POLICY data_archive_global_update ON manual_entry_events
  FOR UPDATE USING (amana_role() IN ('admin','super_admin'))
  WITH CHECK (amana_role() IN ('admin','super_admin'));

ALTER TABLE sheet_replacements ALTER COLUMN exam_id DROP NOT NULL;
ALTER TABLE sheet_replacements ALTER COLUMN old_sheet_id DROP NOT NULL;
ALTER TABLE sheet_replacements ALTER COLUMN replacement_sheet_id DROP NOT NULL;
ALTER TABLE sheet_replacements ALTER COLUMN committee_id DROP NOT NULL;
ALTER TABLE sheet_replacements DROP CONSTRAINT IF EXISTS sheet_replacements_exam_id_fkey;
ALTER TABLE sheet_replacements DROP CONSTRAINT IF EXISTS sheet_replacements_old_sheet_id_fkey;
ALTER TABLE sheet_replacements DROP CONSTRAINT IF EXISTS sheet_replacements_replacement_sheet_id_fkey;
ALTER TABLE sheet_replacements DROP CONSTRAINT IF EXISTS sheet_replacements_committee_id_fkey;
ALTER TABLE sheet_replacements
  ADD CONSTRAINT sheet_replacements_exam_id_fkey FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE SET NULL,
  ADD CONSTRAINT sheet_replacements_old_sheet_id_fkey FOREIGN KEY (old_sheet_id) REFERENCES sheets(id) ON DELETE SET NULL,
  ADD CONSTRAINT sheet_replacements_replacement_sheet_id_fkey FOREIGN KEY (replacement_sheet_id) REFERENCES sheets(id) ON DELETE SET NULL,
  ADD CONSTRAINT sheet_replacements_committee_id_fkey FOREIGN KEY (committee_id) REFERENCES committees(id) ON DELETE SET NULL;

DROP POLICY IF EXISTS data_archive_global_update ON sheet_replacements;
CREATE POLICY data_archive_global_update ON sheet_replacements
  FOR UPDATE USING (amana_role() IN ('admin','super_admin'))
  WITH CHECK (amana_role() IN ('admin','super_admin'));

DROP POLICY IF EXISTS data_archive_global_update ON offline_event_log;
CREATE POLICY data_archive_global_update ON offline_event_log
  FOR UPDATE USING (amana_role() IN ('admin','super_admin'))
  WITH CHECK (amana_role() IN ('admin','super_admin'));

DROP POLICY IF EXISTS data_archive_global_update ON admin_audit_log;
CREATE POLICY data_archive_global_update ON admin_audit_log
  FOR UPDATE USING (amana_role() IN ('admin','super_admin'))
  WITH CHECK (amana_role() IN ('admin','super_admin'));

ALTER TABLE committees ALTER COLUMN exam_id DROP NOT NULL;
ALTER TABLE committees DROP CONSTRAINT IF EXISTS committees_exam_id_fkey;
ALTER TABLE committees
  ADD CONSTRAINT committees_exam_id_fkey
  FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE SET NULL;

DROP TRIGGER IF EXISTS committees_create_serial_range ON committees;
