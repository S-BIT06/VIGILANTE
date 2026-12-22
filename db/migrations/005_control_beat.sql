-- The record of an outage (docs/ARCHITECTURE.md section 6).
--
-- control_beat holds one row: the time of the control process's last pass, by the database's clock.
-- The control process reads it at the start of every pass. When the beat is older than
-- OUTAGE_SECONDS, the whole machine was away (a laptop that shut down, slept or lost power), and the
-- process records one 'outage' event for each running job. Then it writes the new beat.
-- The single row is enforced: id can only be true.
CREATE TABLE control_beat (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  beat_at timestamptz NOT NULL
);
