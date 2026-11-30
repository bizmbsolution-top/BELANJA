# AR Legacy Settlement Reconciliation

Status: read-only production audit; no schema or data changed.

## Confirmed database behavior

### Buyer BA finalization
- `finalize_sales_order_with_audit` locks the sales order and only accepts status `Dikirim`.
- It calculates `final_amount = round(received_weight_kg * final_price_per_kg, 2)`.
- It stores the BA number/date and final amount, then marks the order `Selesai`.
- It does not create a receipt, settlement, or AR record.
- Therefore `sales_orders.final_amount` is the gross BA invoice basis, not proof of cash receipt.

### Existing settlement
- `record_sales_order_settlement` only accepts a completed order with a final BA.
- It rejects a second settlement for the same sales order.
- It starts with gross = `sales_orders.final_amount`, validates the submitted deduction components, then stores:
  - `gross_amount` = gross BA amount
  - `total_deductions` = deductions entered at settlement
  - `amount` = gross less deductions
- The deductions are stored in `sales_order_settlement_deductions`, linked to the settlement. They are not currently stored as BA-time invoice deductions.
- The legacy UI currently presents PPh and SCF as optional choices. This is not the approved rule for new AR: PPh is mandatory at BA finalization, while SCF is an AP cost and must not be an AR deduction.
- Existing settlement rows are historical records. Do not edit, delete, or reinterpret them automatically under the new rules.

### Finance cash synchronization
- An AFTER INSERT trigger on `sales_order_settlements` calls `finance_cash_sync_sales_settlement()`.
- The trigger creates a Finance credit for `sales_order_settlements.amount` (the net amount after legacy deductions), not `gross_amount`.
- The Finance source is `sales_order_settlement` + settlement row ID, with a unique source constraint preventing duplicate ledger entries.
- Thus legacy settlement deductions are not cash receipts and must not be included in Finance cash credits.

## Approved AR implementation implications

1. New AR begins from the gross BA amount at BA finalization, less mandatory PPh.
2. PPh must be calculated from the applicable active master rule and snapshotted on the BA/AR record. Do not hardcode a rate. Prefer a customer-specific active rule over a tenant-generic rule; if no unique applicable rule exists, BA finalization must stop with a configuration error.
3. SCF is excluded from the new invoice deduction and AR flows. When the SCF facility is used, Finance records the SCF charge as company AP using an active company-payable expense category. Link the AP header to the relevant BA with the existing `sales_order_id` field where applicable.
4. Royalty, security, and other operating costs remain company AP and do not reduce AR.
5. New actual bank/cash receipts must be separate append-only records and each posted cash receipt creates one Finance credit for the actual cash amount.
6. PPh is a non-cash statutory deduction from gross BA to establish initial AR; it does not create a Finance cash credit.
7. AP expenses such as SCF, royalty, and security are not buyer-side deductions, not cash receipts, and do not change buyer AR.
8. Do not backfill old settlements as partial receipts. The legacy model has one settlement row per sales order and does not prove a multi-receipt history.
9. Do not create new AR receipt rows from old settlement rows until a transaction-by-transaction reconciliation explicitly establishes what each historic row represents and confirms the corresponding Finance ledger entry.
10. Keep the existing settlement trigger untouched during the AR rollout. New receipt posting must use a different source type and idempotency key to avoid double-counting.

## Legacy transition safeguards

- Preserve historical PPh/SCF deduction rows exactly as recorded.
- Do not automatically move historical SCF deduction amounts into AP; that requires transaction-level evidence and an explicit reconciliation decision.
- Do not infer mandatory PPh was paid/withheld merely because a legacy settlement exists. Review supporting invoice/tax evidence before any historical correction.
- The new AR report must clearly distinguish legacy settlement history from AR invoices created under the new model until reconciliation is approved.

No implementation or migration has been applied from this audit.
