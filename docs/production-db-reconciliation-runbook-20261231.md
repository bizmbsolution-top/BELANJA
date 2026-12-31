# Production Database Reconciliation Runbook

Date: 2026-12-31  
Target: BELANJA Production Supabase project  
Reference environment: Belanja Restore  
Status: Preparation only — no database migration or production deployment authorized by this document.

## 1. Safety boundary

- Do not restore the whole Restore database over Production.
- Do not copy tenant, transaction, cash, bank, payment, or ledger rows from Restore.
- Preserve all Production business data and balances.
- Do not run migrations whose comments or logic are explicitly Production-to-Staging/Restore.
- Take and verify a fresh Production backup immediately before any separately approved production migration.
- Apply and verify the migration sequence in Restore first.
- Production execution requires a separate explicit approval after the Restore test report.

## 2. Observed environment drift

Previous read-only catalog comparison:

| Object | Restore | Production |
|---|---:|---:|
| Public base tables | 69 | 59 |
| Public functions | 88 | 77 |
| Triggers | 51 | 44 |
| RLS policies | 131 | 127 |
| Constraints | 554 | 461 |
| Columns | 896 | 750 |

The migration history comparison found 15 Restore migration entries not present in Production. These are not to be replayed blindly: repository filenames and recorded migration versions do not map one-to-one, and several repository migrations explicitly reconcile Production into Staging.

Data counts also differ (for example, purchase_requests 14 vs 12, expenses 24 vs 23, fund_requests 11 vs 10, sales_orders 5 vs 4). This confirms that Restore is not a data replacement source.

## 3. Feature groups requiring reconciliation

1. Tax master AR/AP and transaction tax snapshots.
2. Purchase request drafts.
3. Purchase down-payment requests and documents.
4. Purchase receipt real price and supplier receivable/offset logic.
5. Supplier refund receipts and cashier ledger references.
6. Sales order receipt drafts and tax lines.
7. Expense payment evidence registration for AP v1 and AP v2.
8. Associated triggers, constraints, indexes, RLS policies, function grants, and Storage policies/buckets.

## 4. Verified high-priority issue: expense payment evidence RPC

Function:
`public.register_expense_payment_document_with_audit(uuid,uuid,text,text,text,bigint)`

Observed in Restore:
- Accepts expenses in payment-waiting status for AP versions 1 and 2.
- Checks active tenant membership or Platform Owner membership.
- Validates PDF/JPEG/PNG and a 10 MiB maximum.
- Inserts into `expense_payment_documents` and writes an audit log.
- Uses SECURITY DEFINER with search_path `public, pg_temp`.
- EXECUTE is granted to service_role only.

Observed in Production:
- Same signature exists, but its body is older and AP-v1-only.
- It does not include the Restore Platform Owner authorization branch.
- ACL observed as postgres/service_role only, matching the intended service-role-only execution boundary.

Candidate repository migration:
`supabase/migrations/20261231120000_fix_expense_payment_evidence_ap_v2.sql`

This migration is a candidate for Restore-first validation. It must not be applied directly to Production until the complete schema and application call path are verified. The candidate writes to the existing `expense_payment_documents` table and does not itself perform payment or debit a cash/bank balance.

## 5. Required production-specific migration design

Do not bundle all differences into one unreviewed migration. Build ordered, idempotent migrations with explicit preconditions:

### Phase A — preflight and compatibility
- Confirm required base tables and columns exist.
- Confirm all existing Production rows satisfy new constraints before adding them.
- Detect duplicate tenant tax codes and abort without merging or deleting records.
- Check current function signatures and dependencies before replacing or adding overloads.
- Confirm migration version collisions and existing migration history.

### Phase B — additive schema
- Add only missing columns and tables.
- Use safe defaults that preserve existing row meaning.
- Add tenant-scoped unique keys and foreign keys only after checking existing duplicates/orphans.
- Avoid destructive column/type changes.

### Phase C — transactional RPCs and triggers
- Port only reviewed function bodies.
- Preserve tenant isolation, role/permission checks, project/warehouse scope, row locks, and idempotency.
- Review SECURITY DEFINER, fixed search_path, EXECUTE grants, and revoke PUBLIC/anon/authenticated as appropriate.
- Preserve existing two-argument RPC behavior where application versions still call it; add overloads rather than replacing incompatible signatures.

### Phase D — RLS and Storage
- Reconcile policies per table using actual application access patterns.
- Do not add broad authenticated policies merely to clear advisor warnings.
- Add required private bucket(s), including `purchase-down-payment-evidence`, with file-size/MIME constraints and tenant-scoped object policies.
- Verify signed URL and upload/download/delete behavior.

### Phase E — indexes and final checks
- Add indexes for new foreign keys and query paths where justified.
- Do not drop indexes merely because advisor reports them unused on a low-traffic environment.
- Re-run schema diff, migration history, advisor checks, and application smoke tests.

## 6. Restore-first test matrix

Required tests before Production approval:

- Tax master: add/edit/disable, tenant isolation, AR/AP selection, no implicit default, all six approved tax codes.
- Purchase: save draft, submit, DP request, Cashier approve/reject/pay, receipt with accepted/rejected weight, real price, supplier receivable creation and offset.
- Supplier refund: record receipt, update supplier AR/refund balance, verify no duplicate ledger movement.
- Sales: finalize with selected taxes, verify AR amount and tax snapshots.
- Expenses: upload/preview/delete evidence; verify AP v1 and AP v2 registration; verify upload alone never marks voucher paid.
- Payments: cash and bank flows, insufficient balance rejection, duplicate-submit protection, and exactly-once ledger effects.
- Roles: Superadmin, Procurement, Cashier, Finance, Sales, Warehouse, Management; tenant/project scope checks.
- Storage: private access, cross-tenant denial, valid and invalid MIME/size tests.

Capture before/after row counts and balance totals in Restore. Expected financial invariants must remain unchanged except for the exact test transaction effects.

## 7. Production go/no-go gates

Production remains NO-GO until all are true:

- A fresh Production backup is completed and restoreability is verified.
- A reviewed Production-specific migration sequence passes on Restore.
- All migrations have explicit preconditions and rollback/forward-recovery notes.
- No unexplained schema, function, trigger, policy, grant, or Storage drift remains.
- End-to-end payment and ledger invariants pass.
- Production migration and deployment receive explicit user approval.

## 8. Current execution record

- Read-only catalog and migration-history audits performed.
- No Production database changes performed.
- No Restore database changes performed during this reconciliation preparation.
- No production deployment performed.
