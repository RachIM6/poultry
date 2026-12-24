-- SPEC-finance FC2, FQ17, FQ28 (T122): a subsidy granted before it is received, and the share its asset's disposal
-- released on its day. Every subsidy recorded so far was granted the day it was received.
ALTER TABLE "Subsidy" ADD COLUMN "grantedOn" DATE;
UPDATE "Subsidy" SET "grantedOn" = "receivedOn";
ALTER TABLE "Subsidy" ALTER COLUMN "grantedOn" SET NOT NULL, ALTER COLUMN "receivedOn" DROP NOT NULL;

ALTER TABLE "SubsidyAsset" ADD COLUMN "disposalReleaseCentimes" BIGINT;
