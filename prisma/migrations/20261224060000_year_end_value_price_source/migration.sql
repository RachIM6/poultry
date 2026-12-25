-- SPEC-finance FC4, FQ20 (T130; the accountant's opinion of 2026-12-16): a meat batch's current value at the close
-- carries its price source, its point-of-sale costs, the reason for a provision, the weighing it was confirmed on and
-- the price's proof. A batch row typed before (a whole value, no source) is no longer read: back to the suggestion.
ALTER TABLE "YearEndValue" ADD COLUMN "priceSource" TEXT,
ADD COLUMN "pointOfSaleCentimes" BIGINT,
ADD COLUMN "reason" TEXT,
ADD COLUMN "weighingDay" DATE,
ADD COLUMN "weighingCount" INTEGER,
ADD COLUMN "weighingGrams" INTEGER,
ADD COLUMN "proofFileId" UUID;
