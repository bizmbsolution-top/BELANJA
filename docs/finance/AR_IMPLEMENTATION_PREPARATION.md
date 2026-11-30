# AR Implementation Preparation

Status: preparation only; no Supabase schema or production data changed.

## Current verified sales flow
- A sales draft is created before dispatch.
- Buyer acceptance is finalized through `finalize_sales_order_with_audit`, with `ba_number`, `ba_date`, final weight, grade, price, and `final_amount`.
- The sales report currently reads `sales_order_settlements` and uses the settlement amount as net revenue; when no settlement exists it falls back to gross `final_amount`. That is a management-report fallback, not proof of cash received.
- Existing `sales_order_settlements` has one row per sales order (unique sales_order_id) and therefore is not a suitable ledger for multiple partial receipts.
- Existing `sales_order_settlement_deductions` belongs to a settlement. It cannot automatically be treated as an invoice-level deduction created at BA finalization.

## Approved business rules
1. Create AR when the buyer BA is finalized.
2. Due date is calculated from BA date, not invoice date.
3. TOP is a freely entered integer number of days.
4. Cash TOP is 0 days; due date equals BA date, but the invoice remains unpaid until an actual receipt is posted.
5. Support multiple receipts/partial payments.
6. Do not treat invoice deductions as cash received.
7. Do not silently reinterpret legacy settlement rows.

## Required data model (not applied)
- Add `payment_terms_days` to `sales_orders`, validated as an integer >= 0 and snapshotted before BA finalization.
- Add `due_date` to `sales_orders`, calculated atomically as `ba_date + payment_terms_days` when BA finalization succeeds.
- Add append-only receipt records linked to tenant and sales order, with positive amount, receipt timestamp, method/reference, evidence metadata, creator and creation timestamp.
- Add append-only receipt reversal records; corrections must reverse rather than edit/delete.
- Add invoice-level deduction records only after reconciling the existing deduction semantics. Never subtract both invoice deductions and settlement deductions for the same economic deduction.
- Enforce tenant consistency and source uniqueness for Finance ledger synchronization. Each posted receipt creates one Finance credit; a reversal creates a compensating Finance entry. Invoice deductions do not create cash entries.
- Reject receipts exceeding outstanding AR unless a separately approved overpayment workflow is designed.

## Security and correctness requirements
- All new tables must have RLS enabled and tenant-scoped policies matching the existing tenant access model.
- Mutations must be transactional and server-authorized; do not rely on client-side tenant IDs or role claims from user metadata.
- Audit actor and timestamps for each posting/reversal.
- Keep legacy settlements read-only in this AR flow until reconciliation is completed.
- AR status is derived: paid when outstanding is zero; otherwise compare current business date with due date (not yet due / due today / overdue).
- Aging is based on due date.
- Preserve the app's Indonesian number formatting convention.

## Deployment boundary
This branch is code/documentation preparation only. A Supabase development branch would incur additional hourly cost, which the user has declined for now. Do not apply AR DDL or mutate production data before the user explicitly authorizes a production migration after go-live. Because the current production schema does not contain the new AR fields/tables, do not deploy UI/actions that query them to a live preview connected to production.

## Next implementation steps after a safe database target is authorized
1. Reconcile existing settlement and deduction rows against Finance cash ledger entries.
2. Finalize exact deduction semantics and Finance source/reversal contract.
3. Implement and test migration, constraints, RLS, RPCs and ledger synchronization.
4. Add TOP capture to the sales draft and persist due date atomically during BA finalization.
5. Add multi-receipt and reversal workflows.
6. Build AR dashboard: Outstanding, Not Yet Due, Due Today, Overdue, aging buckets, customer/invoice drilldown and receipt history.
7. Test tenant isolation, partial receipt, exact payment, overpayment rejection, reversal, TOP 0, due-date boundaries, duplicate submission and Finance ledger idempotency.
8. Deploy to preview and test before any production rollout.
