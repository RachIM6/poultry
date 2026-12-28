import { can, withoutMoney } from "@/lib/permissions";
import { defineMutation, type SyncRegistry } from "@/lib/sync/server";
import { recordConsumption } from "@/modules/sales/application/consumption";
import { cancelSale, correctSale } from "@/modules/sales/application/corrections";
import { approveCredit, createBuyer, recordEggSale, recordHeadSale, recordPayment, recordSale, setBuyerAddress, setCreditLimit, setInstrumentState, unblockBuyer } from "@/modules/sales/application/sales";
import {
  CreateBuyer,
  RecordPayment,
  RecordSale,
  RecordEggSale,
  RecordHeadSale,
  RecordConsumption,
  SALE_MONEY,
  SALES_MUTATIONS as M,
  ApproveCredit,
  CancelSale,
  CorrectSale,
  SetBuyerAddress,
  SetCreditLimit,
  SetInstrumentState,
  UnblockBuyer,
  type BuyerDto,
  type InstrumentStatusDto,
  type PaymentDto,
  type SaleDto,
} from "@/modules/sales/schema";

// Offline sales writes: owners and managers only, since a sale carries prices and amounts (SPEC I5). Workers see the
// birds leave through flock's sold birds, never the sale's money. A home consumption (SPEC-finance FC7) is a worker's
// job too: they record its quantities, the server prices it.
export const salesSync: SyncRegistry = {
  mutations: {
    [M.createBuyer]: defineMutation({ schema: CreateBuyer, action: "sales.manage", apply: (tx, ctx, cmd, meta) => createBuyer(tx, ctx, cmd, meta) }),
    [M.setBuyerAddress]: defineMutation({ schema: SetBuyerAddress, action: "sales.manage", apply: (tx, ctx, cmd, meta) => setBuyerAddress(tx, ctx, cmd, meta) }),
    [M.recordSale]: defineMutation({ schema: RecordSale, action: "sales.manage", apply: (tx, ctx, cmd, meta) => recordSale(tx, ctx, cmd, meta) }),
    [M.recordHeadSale]: defineMutation({ schema: RecordHeadSale, action: "sales.manage", apply: (tx, ctx, cmd, meta) => recordHeadSale(tx, ctx, cmd, meta) }),
    [M.recordConsumption]: defineMutation({ schema: RecordConsumption, action: "flock.record", apply: (tx, ctx, cmd, meta) => recordConsumption(tx, ctx, cmd, meta) }),
    [M.recordEggSale]: defineMutation({ schema: RecordEggSale, action: "sales.manage", apply: (tx, ctx, cmd, meta) => recordEggSale(tx, ctx, cmd, meta) }),
    [M.recordPayment]: defineMutation({ schema: RecordPayment, action: "sales.manage", apply: (tx, ctx, cmd, meta) => recordPayment(tx, ctx, cmd, meta) }),
    [M.setInstrumentState]: defineMutation({ schema: SetInstrumentState, action: "sales.manage", apply: (tx, ctx, cmd, meta) => setInstrumentState(tx, ctx, cmd, meta) }),
    // FN12: lifting a credit block is the owner's call.
    [M.unblockBuyer]: defineMutation({ schema: UnblockBuyer, action: "finance.manage", apply: (tx, ctx, cmd, meta) => unblockBuyer(tx, ctx, cmd, meta) }),
    // FN12, FX2: credit limits and approvals are the owner's.
    [M.setCreditLimit]: defineMutation({ schema: SetCreditLimit, action: "finance.manage", apply: (tx, ctx, cmd, meta) => setCreditLimit(tx, ctx, cmd, meta) }),
    [M.approveCredit]: defineMutation({ schema: ApproveCredit, action: "finance.manage", apply: (tx, ctx, cmd, meta) => approveCredit(tx, ctx, cmd, meta) }),
    // SPEC-finance §9 "Cancelled records": a sale typed wrong, by those who record sales (consumptions included).
    [M.cancelSale]: defineMutation({ schema: CancelSale, action: "sales.manage", apply: (tx, ctx, cmd, meta) => cancelSale(tx, ctx, cmd, meta) }),
    [M.correctSale]: defineMutation({ schema: CorrectSale, action: "sales.manage", apply: (tx, ctx, cmd, meta) => correctSale(tx, ctx, cmd, meta) }),
  },
  entities: {
    buyer: (ctx, data: BuyerDto) => withoutMoney(ctx, data, ["creditLimitCentimes", "creditBlocked"]), // FN12: credit is money (I5)
    sale: (ctx, data: SaleDto) => withoutMoney(ctx, data, SALE_MONEY),
    buyerPayment: (ctx, data: PaymentDto) => withoutMoney(ctx, data, ["amountCentimes", "method", "instrument", "treasuryId"]),
    instrumentStatus: (ctx, data: InstrumentStatusDto) => (can(ctx, "money.read") ? data : undefined),
  },
};
