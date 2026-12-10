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
  IF NEW.node_type='committee' THEN
    IF parent_type IS NULL OR parent_type NOT IN ('city','exam_venue') THEN
      RAISE EXCEPTION 'invalid_parent' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;

  expected_parent_type := CASE NEW.node_type
    WHEN 'governorate' THEN 'ministry'
    WHEN 'city' THEN 'governorate'
    WHEN 'education_directorate' THEN 'city'
    WHEN 'exam_venue' THEN 'education_directorate'
    ELSE NULL
  END;
  IF parent_type IS DISTINCT FROM expected_parent_type THEN
    RAISE EXCEPTION 'invalid_parent' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
