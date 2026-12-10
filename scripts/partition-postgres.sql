-- Optional hosted-Postgres partitioning recipe.
-- Run only after a schema backup and on PostgreSQL, not PGlite.
-- Example: partition custody_events by exam_id with one partition per national exam.

/*
CREATE TABLE custody_events_partitioned (LIKE custody_events INCLUDING ALL)
  PARTITION BY HASH (exam_id);

CREATE TABLE custody_events_p0 PARTITION OF custody_events_partitioned FOR VALUES WITH (MODULUS 4, REMAINDER 0);
CREATE TABLE custody_events_p1 PARTITION OF custody_events_partitioned FOR VALUES WITH (MODULUS 4, REMAINDER 1);
CREATE TABLE custody_events_p2 PARTITION OF custody_events_partitioned FOR VALUES WITH (MODULUS 4, REMAINDER 2);
CREATE TABLE custody_events_p3 PARTITION OF custody_events_partitioned FOR VALUES WITH (MODULUS 4, REMAINDER 3);

INSERT INTO custody_events_partitioned
SELECT * FROM custody_events;

ALTER TABLE custody_events RENAME TO custody_events_pre_partition;
ALTER TABLE custody_events_partitioned RENAME TO custody_events;
*/
