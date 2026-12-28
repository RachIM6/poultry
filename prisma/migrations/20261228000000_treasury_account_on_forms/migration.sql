-- SPEC-finance §9 "Cash box or bank account on the forms" (T132): the cash box or bank account chosen on a sale, a
-- purchase, a buyer's or supplier's payment, or wages paid. Finance puts the cash or bank line on it; null (every record
-- before, and any form that offered no choice) keeps the default rule. Kept as a fact by the module that owns the record.
ALTER TABLE "Sale" ADD COLUMN "treasuryId" UUID;
ALTER TABLE "BuyerPayment" ADD COLUMN "treasuryId" UUID;
ALTER TABLE "Purchase" ADD COLUMN "treasuryId" UUID;
ALTER TABLE "SupplierPayment" ADD COLUMN "treasuryId" UUID;
ALTER TABLE "PayPayment" ADD COLUMN "treasuryId" UUID;
