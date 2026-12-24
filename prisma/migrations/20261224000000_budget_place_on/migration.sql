-- SPEC-finance FN17, §9 FQ32: the planned placement day of a budget with no batch, so the exemption tracker counts only
-- the sales it plans before the fiscal year's last day. Null: not typed (budgets saved before carry none).
ALTER TABLE "Budget" ADD COLUMN "placeOn" DATE;
