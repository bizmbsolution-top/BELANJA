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
- Existing settlement records are consequently not a valid multi-receipt AR ledger.

### Finance cash synchronization
- An AFTER INSERT trigger on `sales_order_settlements` calls `finance_cash_sync_sales_settlement()`.
- The trigger creates a Finance credit for `sales_order_settlements.amount` (the net amount after deductions), not `gross_amount`.
- The Finance source is `sales_order_settlement` + settlement row ID, with a unique source constraint preventing duplicate ledger entries.
- Thus legacy settlement deductions are not cash receipts and must not be included in Finance cash credits.

## AR implementation implications

1. New AR must begin from the gross BA amount at BA finalization, independently of the old settlement table.
2. New actual bank/cash receipts must be separate append-only records and each cash receipt must create one Finance credit for the actual cash amount.
3. If a buyer pays net of withholding or other accepted deductions, the deduction/offset must be represented separately from cash. It must reduce the receivable only when validated and posted; it must never create a Finance cash credit.
4. Do not backfill old settlements as partial receipts. The legacy model has one settlement row per sales order and does not prove a multi-receipt history.
5. Do not create new AR receipt rows from old settlement rows until a reconciliation explicitly establishes what each historic row represents and confirms the corresponding Finance ledger entry.
6. Keep the existing settlement trigger untouched during the AR rollout. New receipt posting must use a different source type and idempotency key to avoid double-counting.

## Business rule still requiring confirmation

For new AR invoices, should buyer deductions such as PPh/SCF/other invoice deductions reduce outstanding AR as a **non-cash settlement/offset** when the deduction is posted, while only the net bank/cash amount is recorded as a Finance cash credit?

Recommended handling: yes—record the actual cash receipt and the accepted deduction/offset as two distinct components of settlement. The sum of posted cash receipts plus posted offsets reduces AR; only cash receipts affect Finance cash. This avoids showing withheld tax as overdue debt while also avoiding overstating cash received.

No implementation or migration has been applied from this audit.
