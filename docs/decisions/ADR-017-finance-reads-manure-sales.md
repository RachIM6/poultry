# ADR-017: Finance reads the manure sold from biosecurity

## Status
Accepted. Decided 2026-12-28 by the product owner (build the money of a manure sale, T135).

## Date
2026-12-28

## Context
- A manure removal (SPEC-m2-compliance BS7) records its destination; `sold` kept the quantity and the recipient, not the money, so the sale never reached the books. SPEC-m2-compliance left it out of scope: « needs a finance posting rule, follow-up ».
- The removal belongs to `biosecurity`: a worker records it on the phone, offline, for the inspection.
- Finance posts the farm events of other modules by reading their change log through their `index.ts` (SPEC-finance FN7). `CAPABILITY-MAP.md` lets `finance` depend on `farm-registry`, `inventory`, `flock`, `eggs`, `sales`, `workforce`, `notifications` and `documents`, not on `biosecurity`.
- The other way round is not allowed: `biosecurity` (L4) cannot call `finance` (L6).
- Moving the money to `sales` would need a buyer, a sale and a batch for what is a log line with a free-text recipient, and two records of one removal.

## Decision
- `finance` may depend on `biosecurity`, through its `index.ts` only (`CAPABILITY-MAP.md`, `eslint.config.mjs`). The layers still point one way: L6 reads L4.
- `biosecurity` owns the removal and its money: amount (integer centimes), payment method (cash or transfer, received at once) and the cash box or bank account chosen (SPEC-finance §9, T132). It exposes `manureSalesChangedSince` for the posting pipeline and `manurePaymentMethod` for the app's sync registry, which checks the account chosen as it does for the other forms.
- Finance posts the sale as a `FarmEvent` of the pipeline (`biosecurity.manureSale`); a newer version reverses and reposts, as FN7 says for every source.

## Consequences
- One more posting source; `biosecurity` stays unaware of finance.
- The compliance record never depends on the money: a worker records the removal without it, and an owner or manager adds it later.
- Any other money in `biosecurity` would need its own decision; this ADR covers the manure sold only.
