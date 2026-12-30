# Restore Reference Baseline — 30 Dec 2026

## Purpose

The Supabase project `BELANJA-RESTORE-20261223` (`lcuvdxrcjpzkveiinsal`) is the current functional and schema reference for the BELANJA application. It contains the latest tested workflows and must be preserved as the source of truth during Production reconciliation.

This document records a read-only inventory. No schema changes, data changes, migration execution, or Production writes were performed while preparing it.

## Live project health

- Restore project status: `ACTIVE_HEALTHY`
- PostgreSQL: 17.12
- Production project: `zguzjoqmghmmviyixecz`
- Production project status was previously confirmed `ACTIVE_HEALTHY`; this document does not authorize any changes to it.

## Object inventory

| Object | Production | Restore |
|---|---:|---:|
| Public base tables | 59 | 69 |
| Public columns | 750 | 896 |
| Public functions | 92 | 105 |
| Public triggers | 44 | 51 |
| Public RLS policies | 160 | 164 |
| Public constraints | 512 | 632 |
| Recorded migrations | 112 | 127 |

Restore has 15 additional recorded migrations beyond Production. Counts are inventory indicators, not proof that all objects are equivalent: function bodies, overloads, policies, grants, triggers, constraints, and bucket configuration still require exact comparison.

## Confirmed missing Production tables

The following tables exist in Restore and are absent in Production:

- `purchase_down_payment_requests`
- `purchase_down_payment_documents`
- `supplier_receivables`
- `supplier_receivable_allocations`
- `supplier_refund_receipts`
- `sales_order_tax_lines`
- `purchase_payment_tax_lines`
- `sales_order_receipt_drafts`
- `customer_tax_components`
- `supplier_tax_components`

The absence of these tables means that the relevant application features cannot be deployed to Production until compatible schema and RPC migrations are prepared and verified.

## Confirmed workflow RPC differences

Production currently has only the existing six-argument purchase receipt settlement RPC and the purchase receipt draft RPC among the queried workflow functions.

Restore additionally has these functions:

- `create_purchase_down_payment_request_with_audit`
- `approve_purchase_down_payment_with_audit`
- `pay_purchase_down_payment_with_audit`
- `reject_purchase_down_payment_with_audit`
- `set_supplier_receivable_decision_with_audit`
- `record_supplier_refund_receipt_with_audit`
- `create_purchase_request_draft_with_audit`
- `submit_purchase_request_draft_with_audit`

The purchase receipt settlement function has the same six-argument identity signature in both databases but materially different bodies. Production's current body does not settle paid DP, apply supplier receivable offsets, or create DP overpayment receivables. Restore's body does. Do not assume same signature means same behavior.

## Restore test data that must be preserved

Read-only inspection found the following existing test records:

- One supplier refund receipt for CEPPI: Rp765,000.
- One linked Project Cash Ledger credit: Rp765,000.
- The linked Return supplier receivable has remaining amount Rp0.
- The linked Return supplier credit has remaining amount Rp0.
- One DP request exists in Restore.

These are existing Restore records and must not be deleted, recreated, copied to Production, or counted twice. Their existence is not authorization to add further test transactions.

## Reconciliation principles

1. Treat Restore as the reference for the latest tested BELANJA behavior and intended schema.
2. Treat Production as a separate live database whose existing records and live function behavior must be preserved.
3. Do not run Restore migrations directly on Production without checking every dependency and current object definition.
4. Prepare Production-specific forward migrations that bridge only the verified gaps.
5. Keep schema migration separate from business data migration. Do not copy Restore tenant, supplier, purchase, payment, Return, refund, cash, or tax test rows to Production.
6. Do not use text replacement against a live RPC body as a substitute for an explicit, reviewed function definition.
7. Reconcile and verify in dependency order: purchase DP/receivables, receipt settlement, tax master and transaction snapshots, buyer receipt drafts, purchase request drafts, then Return refund receipt and cash ledger.
8. Preserve Restore unchanged during this work. All test execution on Restore requires an explicit test plan and must not alter its accepted test baseline.

## Current rollout status

**Not yet ready for Production.** The Production schema and workflow RPCs are materially behind Restore. Existing review-only SQL drafts are not verified migrations and have not been executed. The previous disposable Supabase branch rehearsal failed without exposing a reliable PostgreSQL error; the failure cause remains unknown.

The next engineering task is to finish exact object-level reconciliation (including table columns/defaults, constraints, indexes, triggers, RLS policies, grants, function definitions, storage buckets, and migration history), then complete and statically review the Production-specific migration package. Production rollout remains gated on a successful rehearsal against a disposable Production-schema baseline and a fresh restorable Production backup.
