# BELANJA Production Database Reconciliation — 30 Dec 2026

## Status and safety boundary

This is a **preparation and review package**, not an authorization to modify Production.
- Production Supabase project: `zguzjoqmghmmviyixecz`.
- Restore reference project: `lcuvdxrcjpzkveiinsal`.
- Application branch used as source: `migration/restore-tax-master-reconcile-20261223`, candidate commit `3d43d5f7c879a077616cf67ca622f2076e3f3e34`.
- Production deployment currently remains on its existing commit. No Production migration, SQL write, environment change, or deployment is part of this package.

## Confirmed schema gaps

Read-only checks against Production and Restore showed:

| Capability | Production | Restore |
|---|---:|---:|
| `purchase_down_payment_requests` | missing | present |
| `supplier_receivables` | missing | present |
| `supplier_receivable_allocations` | missing | present |
| `supplier_refund_receipts` | missing | present |
| `sales_order_tax_lines` | missing | present |
| `purchase_payment_tax_lines` | missing | present |
| `sales_order_receipt_drafts` | missing | present |
| `purchase_return_supplier_credits` | present | present |

Production also lacks the related DP, supplier refund, and purchase-draft RPCs found in Restore.

The existing Production tax master table `sales_invoice_deduction_components` is an older shape. Its observed columns did not include the newer `tax_type`, `tax_direction`, `applies_to`, `ar_tax_treatment`, or `ap_tax_treatment` fields. The Production `sales_orders` table also lacked the newer tax snapshot amount fields. These differences mean that transaction-tax RPC migrations cannot be applied as-is.

## Additional exact differences confirmed by the single-result preflight

A focused Production-versus-Restore query confirmed several dependencies that were not obvious from the migration count:

- Production has neither `customer_tax_components` nor `supplier_tax_components`; Restore has both. These assignment tables are required by the current AR/AP tax-selection RPCs.
- Production `sales_invoice_deduction_components` has the older master shape; Restore has `tax_type`, `tax_direction`, `applies_to`, `ar_tax_treatment`, and `ap_tax_treatment`.
- Production `sales_orders` lacks `tax_additions_amount` and `tax_deductions_amount`; Restore has them. Production also lacks `sales_order_tax_lines`.
- Production `purchase_payment_requests` lacks `tax_withheld_amount` and `net_paid_amount`; Restore has them and has `purchase_payment_tax_lines`.
- Production `project_cash_ledger` source check permits exactly four source columns. Restore permits six, adding `purchase_down_payment_id` and `supplier_refund_receipt_id`. The source constraint must be widened only after both referenced tables/columns exist and must continue enforcing exactly one source per row.
- Production `purchase_requests` status constraint permits `Menunggu Barang`, `Selesai`, and `Dibatalkan`; Restore also permits `Draft`. The draft workflow migration must update this check before draft rows or RPCs are enabled.
- Production has no customer/supplier tax assignment tables, so simply adding columns to the master table is insufficient.

These findings strengthen the conclusion that the existing migration files cannot be applied blindly. In particular, tax RPCs and draft RPCs reference objects absent from Production.

## Required migration order

This is a dependency order, not yet an executable migration list. Every stage needs a Production-specific migration after its preconditions are verified.

1. **Baseline and backup gate**
   - Confirm a fresh, restorable Production backup and record its timestamp.
   - Capture current schema definitions, function signatures, constraints, RLS policies, triggers, and migration history.
   - Check for in-flight or partially applied objects before any DDL.
2. **Purchase DP foundation**
   - Verify existing tenant-composite keys and source constraints.
   - Add DP tables, documents, indexes, and tenant isolation only after confirming referenced keys and helper functions.
   - Extend audit action/entity constraints before installing RPCs that emit new audit values.
3. **DP and supplier receivable transaction functions**
   - Reconcile the existing purchase receipt/payment functions first; do not replace them with a function body copied from another schema version.
   - Preserve current cash ledger semantics and ensure a DP cash movement is posted exactly once.
   - Add supplier receivable allocation and same-supplier offset controls.
4. **Tax master and transaction snapshots**
   - Reconcile the old tax master columns and customer/supplier assignment relations with the Restore schema.
   - Add AR/AP tax treatment columns and validated constraints.
   - Add sales and purchase-payment snapshot tables/columns.
   - Replace finalization/payment RPCs only after their exact live signatures and all referenced columns have been reconciled.
5. **Sales receipt draft support**
   - Add the draft table with tenant-composite FK and service-role-only access, then verify the upload/document flow and the draft save/finalize boundary.
6. **Purchase request draft workflow**
   - Reconcile existing status values, cancellation fields, and audit constraints before installing draft RPCs.
   - Verify the existing purchase rows remain unchanged.
7. **Supplier Return refund flow**
   - Only after supplier receivable foundation exists, add Return-linked receivables and refund receipts.
   - Preserve the separation between supplier debt (AP) and refund receivable (AR).
   - Cashier receipt must atomically create one refund receipt and one project-cash credit; no duplicate ledger entry.
   - Validate with actual Return records and never fabricate DP/payment/offset data.

## Non-negotiable invariants

- No existing purchase, receipt, payment, Return, tax master, cash ledger, or sales record is deleted or rewritten merely to make a migration pass.
- No synthetic DP, receipt, refund receipt, or offset rows.
- AP means the company's payable to a supplier. Refund AR means money the supplier owes the company.
- Supplier offsets are restricted to the same supplier and must be traceable.
- Cash receipt and offset are distinct events. A refund is complete only when actual receipts plus valid offsets settle its amount.
- All new tenant-owned tables must retain tenant isolation, correct RLS, server-side role/scope checks, and audit trails.
- Preserve backward-compatible RPC overloads only when their behavior is safe and unambiguous; otherwise coordinate application deployment with the database migration.
- A database rollback plan must be documented per stage. Prefer forward-fix for data-bearing migrations; do not assume dropping new tables is a safe rollback after transactions begin.

## Verification gates before Production

### Gate A — Restore rehearsal
- Apply the exact proposed Production migration files to a disposable clone of the Production schema, not to the live Production project.
- Run the app build and smoke tests against that clone.
- Verify tenant isolation, RLS, function grants, and audit constraints.
- Exercise DP request/approval/payment, receipt settlement, tax selection for AR/AP, purchase draft, buyer receipt draft, Return refund receipt, and cash ledger totals.
- Compare key balances before and after; assert no duplicate cash movement.

### Gate B — Production preflight
- Run `production_reconciliation_preflight.sql` against Production (read-only).
- Confirm the backup is restorable.
- Confirm there are no unexpected schema/function differences from the rehearsed baseline.
- Confirm no active transaction or deployment is using the RPCs being replaced.

### Gate C — Controlled rollout
- Apply one reviewed migration stage at a time during a controlled window.
- Verify each stage before moving to the next.
- Deploy the matching application only after all required database objects are ready.
- Immediately smoke-test login, purchase, cashier, finance, supplier, sales receipt, and tax workflows.
- Stop and roll back/forward-fix on the first unexpected result; do not continue to later stages.

## Known advisor findings to review separately

The Production database advisor reported 13 RLS-enabled tables with no policies, 98 unindexed foreign keys, four multiple-permissive-policy warnings, one duplicate index on `sales_orders`, and leaked-password protection disabled. These findings are not all caused by this feature. Do not bulk-change policies or drop indexes as part of the feature migration. Triage each finding against actual access paths and app usage.

## Current decision

**Not production-ready for this candidate yet.** The current branch contains 34 commits beyond the Production app commit, and the Production database is missing foundational objects used by those app changes. Do not deploy this candidate to Production until Gate A and the full DB/app compatibility review pass.


## Newly confirmed blocker — live purchase receipt RPC divergence

A read-only comparison of the live function definitions found a critical mismatch:

- Production's `complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid)` is an older implementation. It calculates accepted goods using the PO's estimated `price_per_kg`, applies Return replacement credit, and creates a payment request. It has no DP settlement or supplier receivable offset logic.
- Restore's function with the same signature is materially newer. It requires `real_price_per_kg`, settles paid DP, applies Return replacement credit, applies approved supplier receivable offsets, calculates any DP excess receivable, and writes corresponding audit events.
- The supplier Return refund migration `20261230120000_supplier_return_refund_receivable_flow.sql` attempts to patch the receipt RPC by replacing the exact source filter text `and source_receipt_id <> p_receipt_id`. The live Restore function already contains the null-safe expression `and (source_receipt_id is null or source_receipt_id <> p_receipt_id)`; Production's old function does not contain the expected supplier-receivable loop at all. Therefore, that textual patch is not a safe migration strategy for either current live definition.
- The audit allow-lists also differ: Restore already contains DP and supplier-receivable actions/entities; Production does not. The refund migration's audit constraint patch alone does not install the full set of DP/receivable audit values.

**Required remediation:** author a new, explicit Production reconciliation migration for the purchase receipt RPC based on the verified business rules and the exact Production baseline. Do not use a text-replacement patch or assume the Restore function can be installed without reviewing every referenced table, column, constraint, and audit value. The migration must be tested against a disposable clone of Production before any live rollout.

This is a hard blocker for Production rollout. No database changes were made while identifying it.


## Rehearsal environment issue — 30 Dec 2026

A disposable Supabase development branch was requested from the Production project after the user approved the quoted hourly branch cost. Supabase reported the branch as `MIGRATIONS_FAILED`; the preview project status was healthy, but the branch project reference could not be resolved for database inspection. The failed branch was deleted to stop hourly charges.

The platform response did not expose the failing migration name or PostgreSQL error, so the failure cause is **not yet established**. Do not label any particular migration as the cause without a captured error. A future rehearsal must first obtain the exact migration failure detail or use a separately provisioned disposable database with a verified Production schema baseline. The failed branch did not receive the proposed reconciliation package, and no Production DDL was run.

## Exact Production RPC baseline captured

A read-only capture against Production reconfirmed the live signature and body of:

`complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid)`

The live implementation:
- has six arguments and no `real_price_per_kg` argument;
- calculates accepted purchase cost using `v_request.price_per_kg`;
- applies the existing `purchase_return_supplier_credits` replacement credit;
- creates one `purchase_payment_requests` row;
- creates the inventory lot and movement;
- does not read or settle a paid DP;
- does not apply `supplier_receivables` offsets;
- does not create a DP overpayment receivable.

The Production source constraint on `project_cash_ledger` currently enforces exactly one of four sources: `fund_request_id`, `expense_id`, `purchase_payment_request_id`, and `expense_payment_id`. It has no DP or refund receipt source column. Production's `purchase_requests_status_check` permits only `Menunggu Barang`, `Selesai`, and `Dibatalkan`. The live audit action/entity allow-lists also do not yet include the DP and supplier-receivable events/entities required by the newer flow.

A new read-only capture script, `production_rpc_reconciliation_capture.sql`, has been added. It exports the exact live RPC definitions, owners, security settings, ACLs, relevant table columns, and constraints into one JSON result. This should be run and archived before authoring any `CREATE OR REPLACE FUNCTION` migration.

## Next safe engineering step

Do not retry the failed branch blindly and do not run the Restore migrations directly on Production. First obtain a reliable disposable Production schema baseline, then implement in this order:
1. Production-specific DP and supplier-receivable tables/constraints and audit allow-lists.
2. An explicit replacement receipt RPC reconciled against the captured Production body, preserving its receipt evidence checks, Return credit application, lot creation, payment request creation, and audit semantics while adding real-price, DP, and same-supplier offset behavior.
3. Purchase payment and refund receipt RPCs plus their exact ledger-source extensions.
4. Tax and draft migrations after separately reconciling their complete dependencies and RPCs.

Every stage must be tested with rollback-safe fixtures and invariant assertions before the next stage. No Production changes are authorized by this preparation work.


## Production-specific Phase 1 draft — DP and unified supplier receivable foundation

A new **review-only** SQL draft was added under `docs/production-reconciliation/drafts/`:

- `20261230150000_production_dp_supplier_receivable_foundation.sql`
- `verify_dp_supplier_receivable_foundation.sql`

It is deliberately outside `supabase/migrations/`, so it cannot be applied accidentally by the normal migration runner. It has **not** been executed on any database.

### Adaptations from the Restore migration

The draft uses the live Production dependency baseline and makes these changes:
- Creates tenant-composite indexes for the existing Production purchase request, receipt, and Return-credit tables.
- Adds the DP request and private evidence metadata tables.
- Creates one shared `supplier_receivables` table that supports exactly one of two source forms: (a) DP plus receipt, or (b) Return credit. This allows the existing supplier refund design to reuse the same AR balance without synthetic DP/receipt rows.
- Adds same-tenant allocation rows and indexes for later same-supplier offset logic.
- Extends the current four-source project cash check with the fifth DP source. The refund receipt source is intentionally deferred until its table and RPC are introduced in a later stage.
- Extends Production's audit allow-lists for the DP/receivable events used by the existing reviewed RPC design.
- Enables RLS and removes direct browser-role table grants; access remains through server actions using the service role.
- Creates the private DP evidence bucket only if absent and raises an exception if an existing bucket has incompatible settings.

### Additional live baseline detail

Production's `enforce_tenant_row_isolation()` trigger is present. It derives and verifies tenant membership using actor fields and explicit tenant IDs. The new draft explicitly supplies `tenant_id` in every new transaction/audit write; it does not rely on the trigger to infer a tenant from a composite foreign key.

Production's current `project_cash_ledger_source_check` was confirmed to be exactly:
`num_nonnulls(fund_request_id, expense_id, purchase_payment_request_id, expense_payment_id) = 1`.
The DP draft expands that to five mutually exclusive sources. It does not add the refund receipt source prematurely.

### Review gates before this draft can become an executable migration

- Confirm no existing object with a conflicting shape appears between this capture and rehearsal.
- Verify all unique composite indexes can be created without duplicate-data errors.
- Verify RLS/service-role grants and the private bucket settings.
- Run `verify_dp_supplier_receivable_foundation.sql` on a disposable rehearsal database after applying the draft.
- Test DP lifecycle and Return refund source creation, including tenant isolation, before adding transaction RPCs.
- Review the audit action/entity list against every literal emitted by all planned RPCs; no action may be omitted.
- Do not deploy this foundation by itself to Production because the app and transaction RPCs are not yet reconciled.

**Status:** Phase 1 SQL is a first Production-specific draft for code review only. It has not passed database execution or transaction rehearsal. Phase 2 (explicit purchase receipt RPC replacement) remains blocked until the full RPC and schema rehearsal environment is available.


## Additional RPC/constraint issue found during Restore comparison

The Restore receipt RPC automatically allocates any outstanding same-supplier receivable against the next accepted purchase, regardless of its decision status. When an allocation exhausts a receivable, the function changes its status to `Habis Digunakan`. The original foundation constraint, however, requires every status other than `Menunggu Konfirmasi Supplier` to have `decided_at` and `decided_by`. An automatically consumed receivable may not have an explicit supplier decision, so this combination can fail the check constraint and abort the receipt transaction.

The Production-specific foundation draft therefore adjusts the status invariant:
- `Menunggu Konfirmasi Supplier`: decision fields must both be null.
- `Disetujui` or `Ditolak`: decision fields must both be populated.
- `Habis Digunakan`: decision fields may both be null (auto-consumed) or both populated (previously decided, then consumed); a half-populated pair is never allowed.

This preserves the Restore flow's automatic same-supplier allocation semantics without falsely recording supplier approval. The structural assertion script now checks for the revised status constraint. This fix is a draft only and still needs execution against the rehearsal database.

## Return refund migration must be split for the Production-specific foundation

The existing `20261230120000_supplier_return_refund_receivable_flow.sql` cannot be run after the new Phase 1 draft unchanged: it unconditionally adds `source_return_credit_id`, its FK, and its source constraint, which Phase 1 already creates. The Production rollout must use a separate follow-up refund migration that creates the refund receipt table, synchronization triggers, refund receipt RPC, and cash ledger linkage only, while omitting duplicate receivable schema alterations. This is an explicit compatibility requirement, not an optional cleanup.


## Production-specific Phase 2 draft — real-price receipt settlement RPC

A second review-only SQL draft was added:

- `drafts/20261230160000_production_receipt_settlement_rpc.sql`
- `drafts/verify_production_receipt_settlement_rpc.sql`

The draft preserves the exact six-argument function signature used by the current app server action:
`complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid)`.

The current app saves `real_price_per_kg` on the receipt Draft row before calling this RPC; it does not pass real price as an RPC argument. The draft therefore adds `purchase_receipts.real_price_per_kg numeric(18,2)` and reads the persisted snapshot, matching the current app call contract.

The function draft explicitly preserves and reconciles:
- weight/value evidence requirements and accepted/rejected weight balancing;
- real price validation and accepted-goods cost calculation;
- Return replacement credit as a separate lifecycle;
- paid DP settlement and DP overpayment receivable creation;
- same-tenant, same-supplier receivable allocation, including Return-origin receivables;
- one net purchase payment request, one inventory lot, and one inventory movement;
- audit events for receipt, lot, payment, DP settlement, and receivable allocation;
- the full-rejection PO close trigger and its audit event.

It retains invoker security (not `SECURITY DEFINER`) and grants execution only to `service_role`, matching the Production baseline's security model. This must still be checked against the actual application service-role call and all dependent table policies in rehearsal.

### Additional transaction-level tests required

The structural assertion file is not a substitute for data-path testing. A disposable rehearsal must test at least:
1. No DP, no Return credit, accepted goods: gross = net and exactly one payment request/lot/movement.
2. Paid DP smaller than gross: DP is subtracted once and only the remainder becomes AP payment.
3. Paid DP larger than accepted goods: no negative payment; excess becomes one supplier AR receivable.
4. All goods rejected with paid DP: PO closes, no inventory lot/payment request is created, and the full DP becomes one supplier AR receivable.
5. Return replacement credit: only same-supplier replacement credit is consumed, with exact remaining credit.
6. Existing Return refund AR: only the same supplier's outstanding receivable is allocated, and refund credit balance synchronizes after the allocation.
7. Partial offset: the unused supplier receivable balance carries forward without duplicate allocation.
8. A different supplier's receivable is never consumed.
9. Evidence missing, real price missing, invalid weight split, or duplicate finalization: transaction fails without partial writes.
10. Cash ledger totals: DP cash debit is posted once at DP payment; receipt settlement must not post another DP debit or duplicate project-cash movement.

**Status:** Phase 2 is a source-reviewed draft only. Neither Phase 1 nor Phase 2 has been executed against a database. The failed Supabase branch did not provide a usable rehearsal environment. No Production data or schema has been changed.


## Production-specific Phase 3 draft — Cashier refund receipt and Project cash ledger

A third review-only SQL draft was added:

- `drafts/20261230170000_production_supplier_refund_cashier_ledger.sql`
- `drafts/verify_production_supplier_refund_cashier_ledger.sql`

This draft is deliberately different from the Restore refund migration:
- It does not re-add `source_return_credit_id`, its FK, or the exactly-one-source check because Phase 1 already creates them.
- It adds the refund receipt table with tenant-composite supplier and receivable FKs.
- It adds `project_cash_ledger.supplier_refund_receipt_id` and expands the source check from five to six mutually exclusive sources.
- It creates a unique ledger index per refund receipt, so a receipt cannot create two Project cash credits.
- It uses the existing private `expense-payment-evidence` bucket used by the Cashier server action; no new bucket is created.
- It adds the Return-decision trigger, the Return-balance synchronization trigger, and the audited refund receipt RPC.
- The RPC resolves the originating Project from the Return's source purchase request and atomically creates the refund receipt and one positive Project cash credit.
- Backfill of existing refund decisions is guarded: if any historical row has no verifiable active tenant member/Platform Owner as its original actor, the migration stops rather than inventing an actor identity.

The application server action confirms the intended behavior: only Cashier (or tenant Superadmin) can record the receipt; it checks project scope, requires evidence, uploads to the existing evidence bucket, and calls the seven-argument refund RPC. The database RPC remains service-role-only.

### Refund settlement invariants to test

- Cash receipt and supplier offset reduce the same `supplier_receivables.remaining_amount` balance.
- The Return credit mirrors that balance and reaches `refunded` only at zero.
- Cash receipt creates exactly one positive Project cash ledger entry.
- An offset creates no cash ledger entry.
- No refund receipt can exceed remaining AR.
- A DP-origin receivable cannot be recorded through the Return refund receipt RPC.
- Cashier cannot record a refund outside their permitted Project scope (enforced by the server action).
- A transaction failure must leave no receipt, no cash ledger entry, and no reduced AR balance.

**Status:** Phase 3 is a draft only and has not been executed. It depends on Phase 1 and Phase 2. No Production DDL or data writes have occurred.


### Production Return-refund backfill preflight

A read-only aggregate query against Production found:
- Return credits already decided as `refund` and still `refund_pending`: **0**
- Such rows without a recorded actor: **0**
- Such rows with an inactive/unverifiable actor: **0**
- Outstanding amount across those rows: **Rp0**

Therefore the Phase 3 backfill currently has no historical Production refund rows to migrate. This does not remove the need for the guarded backfill because new rows may exist by the time rollout is approved; the preflight must be repeated immediately before migration.
