-- DigestRun becomes a claim with a lifecycle instead of a bare "already sent"
-- marker: a run that fails can release its claim and be retried, and a crashed
-- run's stale claim can be taken over after the timeout.
--
-- Existing rows were written by runs that already finished, so the defaults
-- ("done", claimed at row creation) describe them correctly.

ALTER TABLE "DigestRun" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'done';
ALTER TABLE "DigestRun" ADD COLUMN "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
