# AR Implementation Preparation

Status: preparation only; no Supabase schema or production data changed.

## Current verified sales flow
- A sales draft is created before dispatch.
- Buyer acceptance is finalized through `finalize_sales_order_with_audit`, with `ba_number`, `ba_date`, final weight, grade, price, and `final_amount`.
- The sales report currently reads `sales_order_settlements` and uses the settlement amount as net revenue; when no settlement exists it falls back to gross `final_amount`. That is a management-report fallback, not proof of cash received.
- Existing `sales_order_settlements` has one row per sales order (unique sales_order_id) and therefore is not a suitable ledger for multiple partial receipts.
- Existing `sales_order_settlement_deductions` belongs to a settlement. It cannot automatically be treated as an invoice-level deduction created at BA finalization.
- Existing invoice deduction master contains PPh and SCF components; the legacy settlement UI currently makes both optional. That behavior does not satisfy the approved AR rule for mandatory PPh.

## Approved business rules
1. Create AR when the buyer BA is finalized.
2. Due date is calculated from BA date, not invoice date.
3. TOP is a freely entered integer number of days.
4. Cash TOP is 0 days; due date equals BA date, but the invoice remains unpaid until an actual receipt is posted.
5. PPh is mandatory for each BA, calculated using the applicable active PPh rule and snapshotted at BA finalization. It reduces the initial AR.
6. SCF is not an invoice deduction and is excluded from the AR calculation. When the SCF facility is actually used, record it as an optional company expense/AP and link the AP document to the relevant BA where applicable.
7. Royalty, security, and similar operating costs remain company AP costs; they do not reduce buyer AR.
8. Support multiple receipts/partial payments.
9. Do not treat invoice deductions or AP costs as cash received.
10. Do not silently reinterpret legacy settlement rows.

## Required data model (not applied)
- Add `payment_terms_days` to `sales_orders`, validated as an integer >= 0 and snapshotted before BA finalization.
- Add `due_date` to `sales_orders`, calculated atomically as `ba_date + payment_terms_days` when BA finalization succeeds.
- Persist a PPh snapshot for each finalized BA/AR: applicable rule/component reference, rate, calculation basis, gross base, calculated amount, and timestamp/actor as appropriate. Do not hardcode 2%; use the applicable configured master rule.
- Resolve exactly one applicable active PPh rule for a BA (customer-specific rule takes precedence over tenant-generic rule). If no rule or conflicting rules exist, block BA finalization and show a clear configuration error; do not silently omit PPh.
- Any PPh exemption/correction must be an explicit, audited Owner-authorized exception, not a Finance-side optional checkbox.
- Remove SCF from the sales invoice deduction choices for the new AR flow. Do not apply SCF to AR or create a buyer-side SCF offset.
- Production read-only audit found no SCF-named row in `expense_categories`. The MBS tenant has active `Royalti Fee Kemitraan` and `Biaya Keamanan` company-payable categories, but no SCF category was found. Add/configure an active SCF company-payable category as a separate, explicitly authorized category-master change before users need to record SCF. Do not silently alter production data in this preparation step. SCF is entered through AP only when the facility is used and may reference one BA using the existing AP header `sales_order_id`.
- Add append-only receipt records linked to tenant and sales order, with positive amount, receipt timestamp, method/reference, evidence metadata, creator and creation timestamp.
- Add append-only receipt reversal records; corrections must reverse rather than edit/delete.
- Keep invoice deductions separate from AP costs. PPh is a non-cash statutory deduction that reduces initial AR; SCF/royalty/security AP entries do not reduce AR and do not create buyer receipts.
- Enforce tenant consistency and source uniqueness for Finance ledger synchronization. Each posted cash receipt creates one Finance credit; a reversal creates a compensating Finance entry. PPh and AP costs do not create cash receipt entries.
- Reject receipts exceeding outstanding AR unless a separately approved overpayment workflow is designed.

## Security and correctness requirements
- All new tables must have RLS enabled and tenant-scoped policies matching the existing tenant access model.
- Mutations must be transactional and server-authorized; do not rely on client-side tenant IDs or role claims from user metadata.
- Audit actor and timestamps for each posting/reversal.
- Keep legacy settlements read-only in this AR flow until reconciliation is completed. Historical optional SCF/PPh deductions must not be rewritten or treated as the new AR model.
- AR status is derived: paid when outstanding is zero; otherwise compare current business date with due date (not yet due / due today / overdue).
- Aging is based on due date.
- Preserve the app's Indonesian number formatting convention.

## Deployment boundary
This branch is code/documentation preparation only. A Supabase development branch would incur additional hourly cost, which the user has declined for now. Do not apply AR DDL or mutate production data before the user explicitly authorizes a production migration after go-live. Because the current production schema does not contain the new AR fields/tables, do not deploy UI/actions that query them to a live preview connected to production.

## Next implementation steps after a safe database target is authorized
1. Reconcile existing settlement and deduction rows against Finance cash ledger entries; preserve legacy records as-is.
2. Validate PPh master configuration and define the audited exception process; confirm SCF company-payable category exists for each tenant.
3. Finalize migration, constraints, RLS, RPCs and Finance source/reversal contract.
4. Add TOP capture to the sales draft and persist due date plus mandatory PPh snapshot atomically during BA finalization.
5. Add multi-receipt and reversal workflows.
6. Confirm the AP form can select the SCF category and link an AP document to the relevant BA; keep SCF out of invoice deduction selection.
7. Build AR dashboard: Outstanding, Not Yet Due, Due Today, Overdue, aging buckets, customer/invoice drilldown and receipt history.
8. Test tenant isolation, PPh required/missing/ambiguous rule, TOP 0, due-date boundaries, partial/exact payment, overpayment rejection, reversal, duplicate submission and Finance ledger idempotency.
9. Deploy to preview and test before any production rollout.
