DROP POLICY IF EXISTS data_archives_super_admin_delete ON data_archives;
CREATE POLICY data_archives_super_admin_delete ON data_archives
  FOR DELETE USING (amana_role() = 'super_admin');
