// Public API of the `sales` module (see CAPABILITY-MAP.md). Other modules import only from here,
// or from ./schema for what the offline client needs (ADR-008).
export { salesSync } from "./sync";
export { toValue } from "./domain/valuation";
export { sendInstrumentReminders } from "./application/reminders";
export { findSale } from "./infrastructure/sales"; // T132: a corrected sale's payment method, for the app's sync registry
export { consumptionsBetween, instrumentStepsChangedSince, instrumentsToCollect, lastSales, ledgerTagsOf, paymentsChangedSince, salesByBatch, salesChangedSince, type Consumption, type InstrumentStep, type LastSale, type PaymentChange, type SaleChange, type Voided } from "./application/changes";
