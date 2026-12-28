-- SPEC-m2-compliance BS7, SPEC-finance §9 "Manure sold (T135)": the money of a manure removal marked `sold`, paid at once
-- in cash or by transfer, typed by an owner or a manager (money.read). Null on every removal before, on any other
-- destination and on a sale recorded by a worker until the amount is added. Kept as a fact by biosecurity; finance posts it.
ALTER TABLE "ManureRemoval" ADD COLUMN "amountCentimes" BIGINT;
ALTER TABLE "ManureRemoval" ADD COLUMN "paymentMethod" TEXT;
ALTER TABLE "ManureRemoval" ADD COLUMN "treasuryId" UUID;
