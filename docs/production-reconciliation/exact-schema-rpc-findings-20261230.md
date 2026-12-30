# Exact schema and RPC reconciliation findings — 30 Dec 2026

This is a read-only follow-up to `restore-reference-status-20261230.md`. It records additional findings from live metadata queries on Production and Restore.

## Core table column differences

Restore has these columns absent in Production:

- `project_cash_ledger.purchase_down_payment_id`
- `project_cash_ledger.supplier_refund_receipt_id`
- `purchase_payment_requests.tax_withheld_amount`
- `purchase_payment_requests.tax_added_amount`
- `purchase_payment_requests.net_paid_amount`
- `purchase_receipts.real_price_per_kg`
- `purchase_requests.ap_tax_enabled`
- `purchase_requests.ap_tax_component_ids`
- `purchase_requests.expected_delivery_date`
- `sales_invoice_deduction_components.tax_type`
- `sales_invoice_deduction_components.tax_direction`
- `sales_invoice_deduction_components.applies_to`
- `sales_invoice_deduction_components.ar_tax_treatment`
- `sales_invoice_deduction_components.ap_tax_treatment`
- `sales_orders.tax_additions_amount`
- `sales_orders.tax_deductions_amount`

These columns need to be reconciled with defaults, nullability, checks, foreign keys, and existing Production data before any DDL is approved.

## RPC body identity and execution grants

The six-argument function `complete_purchase_receipt_with_supplier_credit_and_split_with_a` has the same identity signature in both databases, but different body hashes:

- Production: `e739646076f76382c1f156e8f8ca112c`
- Restore: `09c8e4b4c7d8b5bf65f085c5eb745d23`

Both currently deny EXECUTE to `anon` and `authenticated`, and grant EXECUTE to `service_role`. The function body must be reconciled explicitly; a text-replacement patch is not safe.

The existing `create_purchase_receipt_draft_with_audit` function body hash matches between environments (`473654c0a47be8574069779c685c48c2`) and the queried execution grants also match.

## Tax master constraint mismatch

Restore's tax component table has additional checks for tax direction, AR/AP applicability, and AR/AP treatment. Its current tax type check permits `PPN`, `PPH`, and `OTHER`.

This is a significant point to reconcile with the product's agreed tax-code vocabulary (PPN, PPh21, PPh23, PPh4(2), PPNBM, BM). Do not assume the current Restore tax_type constraint already represents those six codes. Review application mappings and existing component rows before changing this check or migrating data.

Production currently has only calculation-method and non-negative-default-value checks on this table; it lacks the additional tax columns and constraints.

## RLS and Storage

- The nine queried feature tables have four RLS policies in Restore and none in Production.
- Restore's four policies are tenant-membership scoped and apply to customer/supplier tax component tables and SELECT access to sales-order/purchase-payment tax line tables.
- DP, supplier receivable, allocation, and refund receipt tables are not represented by those four policies. Their RLS and grants must be reviewed as a separate service-role-only access pattern; do not blindly add broad authenticated policies.
- The `expense-payment-evidence` Storage bucket exists in both environments and is private, with a 10 MiB size limit and PDF/JPEG/PNG MIME allow-list. Do not recreate or make it public.

## Next checks before migration package approval

1. Compare all relevant indexes and foreign keys, especially tenant-composite keys.
2. Compare all policies, table grants, function grants, and function bodies for every migration RPC.
3. Validate Production data against proposed NOT NULL, CHECK, and FK constraints before applying them.
4. Reconcile the six agreed tax codes with actual Restore tax master rows and UI mapping.
5. Build and verify Production-specific forward migrations, then rehearse against a disposable baseline. No Production writes or deployment are authorized by this document.
