-- SPEC-finance FC4, FQ19 (T129; the accountant's opinion of 2026-12-16): an owner or a manager flags a day's dead as an
-- exceptional mortality (epidemic, accident); the close leaves the cost they carried up to that day out of the batch's
-- value. Every day recorded before stays normal mortality.
ALTER TABLE "DailyEntry" ADD COLUMN "deathExceptional" BOOLEAN NOT NULL DEFAULT false;
