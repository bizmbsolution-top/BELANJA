# Restore vs Production: indexes, RLS, grants, constraints, and data preflight

Date: 2026-12-30  
Scope: read-only comparison of Restore project `lcuvdxrcjpzkveiinsal` and Production project `zguzjoqmghmmviyixecz`. No database writes or deployments were performed.

## Findings

### 1. Tenant isolation and relational integrity

Restore has composite tenant-scoped foreign keys for the new DP and supplier receivable/refund model, including:
- DP request -> PO, Project, Supplier.
- Supplier receivable -> Supplier and one source (DP + receipt pair, or Return supplier credit).
- Refund receipt -> Supplier and Supplier receivable.
- Project cash ledger -> DP and refund receipt.
- Supplier receivable allocation -> receivable, receipt, and PO.

Restore also has supporting tenant composite unique indexes and lookup indexes. Production currently lacks these new tables, columns, and corresponding constraints. The Production migration sequence must create parent composite unique indexes before dependent foreign keys, then create source tables before ledger references.

Production preflight checks on existing rows returned:
- 31 project cash ledger rows; all have exactly one existing source.
- 0 purchase requests with a project belonging to a different/missing tenant.
- 0 purchase requests with a supplier belonging to a different/missing tenant.
- 0 purchase receipts with a PO belonging to a different/missing tenant.
- Existing purchase request statuses: 10 `Selesai`, 2 `Dibatalkan`; no existing Draft rows.

These checks are read-only and do not prove every future constraint will validate; all migration assertions and post-migration checks remain required.

### 2. RLS, policies, and grants

Restore has RLS enabled on all inspected feature tables. Its intended access patterns are mixed:
- DP requests, supplier receivables, allocations, and refund receipts are service-role-mediated; RLS is enabled and no browser-facing policies were found on those tables.
- Customer/supplier tax component mapping tables have tenant-membership-scoped authenticated ALL policies.
- Sales-order and purchase-payment tax-line tables have tenant-membership-scoped authenticated SELECT policies.

Important correction for the Production drafts: do not copy broad default table grants as an access model. The phase-1 draft explicitly revokes browser roles for DP/receivable tables and grants service_role only; preserve that. Tax mapping/line grants and policies should be reproduced deliberately, with tenant membership checks and application role checks; never add a blanket authenticated policy. The observed function grants for Restore's DP/refund RPCs are service_role only (anon=false, authenticated=false).

### 3. RPC security and behavior

Inspected Restore DP/refund RPCs are SECURITY INVOKER (not SECURITY DEFINER) and set `search_path=public, pg_temp`. Their EXECUTE privileges are service_role only. Preserve these properties in Production.

Restore RPCs include request, approve, pay, reject, refund receipt, and supplier receivable decision flows. The refund receipt RPC:
- accepts only a Return-origin receivable;
- requires positive amount, timestamp, supported payment method, and evidence path;
- locks the receivable and Return credit;
- rejects amount above remaining balance;
- inserts one refund receipt and one positive Project cash ledger credit;
- updates receivable balance and relies on the synchronization trigger for Return credit balance;
- writes an audit event.

The receipt completion RPC body differs materially between Production and Restore (hashes recorded in the prior exact schema/RPC report). The Production replacement draft remains necessary to support DP settlement, same-supplier receivable offset, Return credit, DP excess, and audit behavior. Do not substitute a superficial schema-only migration.

### 4. Decision-state constraint correction

Restore's actual `supplier_receivables_decision_fields_check` requires:
- `Menunggu Konfirmasi Supplier`: both `decided_at` and `decided_by` are NULL.
- Every other status, including `Habis Digunakan`: both fields are NOT NULL.

The phase-1 Production draft previously allowed `Habis Digunakan` with both fields NULL. That would not exactly match Restore. Corrected the draft to match Restore in commit `bafca2f8ed57f9871c304c993b2cdd91581ded2f`.

### 5. Tax master remains a migration blocker

Restore's component schema has the richer columns `tax_type`, `tax_direction`, `applies_to`, `ar_tax_treatment`, and `ap_tax_treatment`; Production's `sales_invoice_deduction_components` currently has only the older base columns and lacks those five fields.

Restore's inspected tenant rows include:
- PPN, type PPN, output/add treatment;
- PPH, type PPH, withholding treatment;
- PPH23, still stored with `tax_type='PPH'`, withholding treatment.

Therefore the business vocabulary requested for BELANJA (PPN, PPh21, PPh23, PPh4(2), PPNBM, BM) is not yet fully reflected as six canonical tax types in the Restore data. Do not silently hardcode a six-value database constraint or claim tax migration is complete. First reconcile code/type mapping, AR/AP treatment, existing tenant rows, and the UI's actual lookup logic. The old Production table also has a customer-specific legacy shape; migration must preserve existing customer references and data.

### 6. Existing data and storage

Production existing source rows pass the narrow source/tenant checks above. Existing private evidence bucket `expense-payment-evidence` is already present in both environments; do not recreate it or make it public. Refund evidence should continue to use the established private bucket and its existing 10 MiB PDF/JPEG/PNG constraints.

## Remaining gates before any Production change

1. Complete tax code/type reconciliation and inspect all tax-related app queries/actions against the final schema.
2. Review every migration draft end-to-end for ordering, idempotency, constraint naming, RLS, grants, trigger behavior, and audit allow-lists.
3. Run a faithful rehearsal against a disposable clone/branch of the Production baseline. Existing Restore is the canonical functional reference and must not be reset or repurposed as a blank rehearsal.
4. Run post-migration SQL assertions and role-level smoke tests (Cashier, Finance, Procurement, Sales, Superadmin) including tenant isolation and duplicate-ledger prevention.
5. Only after those gates and explicit approval: take/verify a fresh Production backup, apply ordered migrations, deploy the matching app commit, and run controlled smoke tests.

## Safety status

- Restore: read-only inspection only; existing accepted transaction data preserved.
- Production: read-only inspection only; no DDL/DML, migration, settings, or deployment changes.
- This report is a reconciliation artifact, not a production go-live approval.
