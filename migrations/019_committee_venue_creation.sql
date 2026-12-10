DROP POLICY IF EXISTS org_nodes_insert_scope ON org_nodes;
CREATE POLICY org_nodes_insert_scope ON org_nodes FOR INSERT WITH CHECK (
  amana_global_access()
  OR (
    node_type='city'
    AND amana_role()='governorate_admin'
    AND parent_id=amana_scope_node_id()
  )
  OR (
    node_type='exam_venue'
    AND amana_role()='governorate_admin'
    AND amana_node_in_scope(parent_id)
  )
  OR (
    node_type='committee'
    AND amana_role() IN ('governorate_admin','venue_admin')
    AND amana_node_in_scope(parent_id)
  )
);
