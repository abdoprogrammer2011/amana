DROP TRIGGER IF EXISTS org_nodes_validate_parent ON org_nodes;

ALTER TABLE org_nodes DROP CONSTRAINT IF EXISTS org_nodes_node_type_check;
UPDATE org_nodes venue
SET parent_id=directorate.parent_id
FROM org_nodes directorate
WHERE venue.node_type='exam_venue'
  AND directorate.node_type='education_directorate'
  AND venue.parent_id=directorate.id;

UPDATE org_nodes
SET node_type='exam_venue'
WHERE node_type='education_directorate';

INSERT INTO org_nodes(id,name,node_type,parent_id)
SELECT 'org-venue-city-' || city.id,
       'مقرات لجنة ' || city.name,
       'exam_venue',
       city.id
FROM org_nodes city
WHERE city.node_type='city'
ON CONFLICT (id) DO NOTHING;

UPDATE org_nodes committee_node
SET parent_id=venue.id
FROM org_nodes city
JOIN org_nodes venue ON venue.id='org-venue-city-' || city.id
WHERE committee_node.node_type='committee'
  AND committee_node.parent_id=city.id;

ALTER TABLE org_nodes
  ADD CONSTRAINT org_nodes_node_type_check
  CHECK (node_type IN ('ministry','governorate','city','exam_venue','committee'));

CREATE OR REPLACE FUNCTION amana_validate_org_node_parent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  parent_type text;
  expected_parent_type text;
BEGIN
  IF NEW.node_type='ministry' THEN
    IF NEW.parent_id IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_parent' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;

  SELECT node_type INTO parent_type FROM org_nodes WHERE id=NEW.parent_id;
  expected_parent_type := CASE NEW.node_type
    WHEN 'governorate' THEN 'ministry'
    WHEN 'city' THEN 'governorate'
    WHEN 'exam_venue' THEN 'city'
    WHEN 'committee' THEN 'exam_venue'
    ELSE NULL
  END;
  IF parent_type IS DISTINCT FROM expected_parent_type THEN
    RAISE EXCEPTION 'invalid_parent' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS org_nodes_validate_parent ON org_nodes;
CREATE TRIGGER org_nodes_validate_parent
  BEFORE INSERT OR UPDATE OF parent_id,node_type ON org_nodes
  FOR EACH ROW EXECUTE FUNCTION amana_validate_org_node_parent();

DELETE FROM org_node_closure;
WITH RECURSIVE tree(ancestor_id, descendant_id, depth) AS (
  SELECT id, id, 0 FROM org_nodes
  UNION ALL
  SELECT tree.ancestor_id, child.id, tree.depth + 1
  FROM tree
  JOIN org_nodes child ON child.parent_id=tree.descendant_id
)
INSERT INTO org_node_closure(ancestor_id, descendant_id, depth)
SELECT ancestor_id, descendant_id, depth FROM tree;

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
