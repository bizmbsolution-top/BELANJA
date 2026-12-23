# BELANJA Production Reconciliation Audit — 23 Dec 2026

## Scope and safety boundary

Read-only audit of:
- Vercel Production deployment at `a6ce23b91934190a3b482879254aad3b47af4612`
- Supabase Production project `zguzjoqmghmmviyixecz`
- Staging commit `133ce2d52c2180621448f01d6cc280587606ee78`
- Supabase Staging project `fupysobjbzggxidrgfcu`

No Production deployment, SQL mutation, migration, data copy, or Storage change was performed.

## Executive decision

**NO-GO for deploying the current Staging branch or applying its migration history wholesale to Production.**

Production and Staging are materially different. Production has live business records and a different schema/migration history. A selective, freshly authored and reviewed Production migration set is required.

## Deployment and Git comparison

- Production Vercel deployment: READY, alias `belanja.sentralogis.com`, commit `a6ce23b`.
- Staging Vercel deployment: READY, commit `133ce2d`.
- GitHub comparison: Staging is 306 commits ahead of Production; Production is 0 commits ahead of Staging.
- The existing branch `release-candidate/production-hardening` is diverged (41 ahead / 153 behind the Production commit) and is not a safe release base.
- `backup/production-pre-golive-20261218` is identical to the Production commit (verified).

## Supabase project health

- Production: ACTIVE_HEALTHY, region ap-southeast-1, PostgreSQL 17.11.
- Staging: ACTIVE_HEALTHY, region eu-west-1, PostgreSQL 17.12.
- Recorded migration entries: Production 112; Staging 90. The histories are not equivalent and do not form a safe linear migration sequence.

## Important table/schema gaps

| Area | Production | Staging | Assessment |
|---|---|---|---|
| DP requests/documents | Missing | Present | Required before deploying DP UI/RPC |
| Supplier receivables/allocations | Missing | Present | Required before supplier credit/offset flows |
| Purchase receipt real price | Missing `real_price_per_kg` | Present | Required for final receipt costing |
| Purchase request tax selection | Missing `expected_delivery_date`, `ap_tax_enabled`, `ap_tax_component_ids` | Present | Required for AP tax choice at PO |
| Purchase payment tax | Missing tax columns and tax-lines table | Present | Required for AP tax settlement |
| AR tax snapshots | Missing tax lines and AR tax totals | Present | Required for AR tax reporting/settlement |
| Customer tax assignment | Missing | Present | Required for customer-specific tax selection |
| Supplier tax assignment | Missing | Present | Required for supplier-specific tax selection |
| Sales receipt draft | Missing | Present | Required for save-before-finalize flow |
| Sales document description | Missing | Present | Needed for evidence captions |
| Project cash ledger | No DP reference column | Has `purchase_down_payment_id` | Must be reconciled with ledger invariants |

Production and Staging also have differing definitions/defaults/nullability on shared tables. These must be diffed and resolved table-by-table; do not overwrite Production definitions with Staging definitions.

## Existing live data (read-only row counts)

| Table | Production | Staging |
|---|---:|---:|
| purchase_requests | 12 | 5 |
| purchase_receipts | 11 | 5 |
| purchase_payment_requests | 11 | 4 |
| sales_orders | 4 | 1 |
| sales_order_receipts | 1 | 1 |
| sales_invoice_deduction_components | 3 | 3 |
| sales_order_settlements | 0 | 0 |

These counts demonstrate that Production contains live records not present in Staging. Do not copy Staging business rows into Production or truncate/replace Production tables.

## Migration disposition

### Do not apply to Production as-is

1. `20261216130000_reconcile_staging_existing_columns_and_expense_cancel.sql`
   - Written to reconcile Staging's existing tables against a Production catalog.
   - Includes function replacement and removal of an older function signature.
   - Not a validated Production migration.

2. `20261216140000_add_missing_production_tables_staging.sql`
   - Explicitly adds Production catalog tables that were absent in Staging.
   - Direction is Production → Staging, not Staging → Production.

3. `20261216150000_sync_production_functions_staging.sql`
   - Explicitly syncs Production functions into Staging.
   - Must never be replayed as a Production upgrade.

4. `20261216141000_add_missing_existing_table_indexes.sql`, `20261216142000_add_missing_staging_storage_buckets.sql`, `20261216143000_restore_missing_staging_triggers.sql`, `20261216144000_complete_staging_policies_triggers_metadata.sql`, `20261216153000_align_staging_constraints.sql`, `20261216154000_fix_staging_policies_and_indexes.sql`, `20261216155000_align_staging_table_grants.sql`
   - Staging reconciliation/repair set; review source and target assumptions individually. Do not replay as a batch.

### Requires a consolidated, newly authored Production migration

- DP foundation and transactional RPCs.
- DP-aware receipt settlement.
- Supplier receivable creation, approval decision, and allocation.
- Real purchase price per kg.
- AP/AR tax master assignments and immutable tax snapshots.
- Sales receipt drafts and photo/evidence descriptions.
- Purchase payment tax lines and gross/net payment calculation.
- Latest supplier receivable approval guard.

Important sequence warning: the Staging history includes `20261216210000_auto_supplier_receivable_offset.sql`, which removes the approval-only allocation guard, followed later by `20261218190000_only_allocate_approved_supplier_receivables.sql`, which restores the approved-only guard. A Production release must implement the final approved-only behavior directly and must not leave the intermediate permissive behavior active.

## Security review notes

Supabase security advisor reports RLS-enabled tables without direct policies (13 findings on Production; 18 on Staging) and leaked-password protection disabled on both projects. Some tables may intentionally be service-role/RPC-only; validate grants, function ownership/security-definer behavior, and RLS policies before adding or changing policies. Do not blanket-enable policies or grant broad access.

## Required next steps before Production release

1. Verify a fresh Production database restore point in Supabase Dashboard, and separately back up Storage Objects. The previously observed automatic daily physical backup did not include Storage Objects and was dated 18 Dec 2026 WIB; it is not proof of a fresh 23 Dec restore point.
2. Take a fresh Production schema-only and data backup/export using a supported backup method.
3. Build a complete, exact column/constraint/index/trigger/function/RLS diff for every table touched by the candidate features.
4. Author a new minimal additive Production migration sequence. Preserve existing Production records and existing working workflows.
5. Test that migration set on an isolated clone/branch of Production, including rollback/recovery validation.
6. Deploy application code only after the required schema is present and smoke tests pass.
7. Release incrementally with a tested rollback deployment and post-release verification.


## Follow-up read-only catalog and advisor checks (23 Dec 2026)

A focused catalog query was run against both projects after the initial audit. No SQL mutations were made.

### RLS tables with no policies

RLS is enabled, but the following feature-area tables have zero policies:

- Production: `purchase_receipt_credit_allocations`, `purchase_return_items`, `purchase_return_supplier_credits`, `purchase_returns`, `sales_order_receipts`, `supplier_bank_accounts`.
- Staging: `purchase_down_payment_documents`, `purchase_down_payment_requests`, `purchase_receipt_credit_allocations`, `purchase_return_items`, `purchase_return_supplier_credits`, `purchase_returns`, `sales_order_receipt_drafts`, `sales_order_receipts`, `supplier_bank_accounts`, `supplier_receivable_allocations`, `supplier_receivables`.

For several of these tables, `anon` and `authenticated` have table-level DML grants despite zero RLS policies. With RLS enabled and no matching policies, direct row access is denied (fail-closed); however, the grants are unnecessarily broad and should be reduced to the minimum required roles after confirming all application access paths. Tables that are deliberately RPC/service-role-only should not receive broad authenticated policies just to clear an advisor warning.

### Function metadata differences requiring source-level review

The focused metadata inventory confirms that the Production and Staging function sets are not interchangeable. Examples include:

- Staging has `pay_purchase_down_payment_with_audit` and `reject_purchase_down_payment_with_audit`; Production does not.
- Staging has a tax-parameter overload of `pay_purchase_payment_with_audit`; Production has only the non-tax overload.
- The same no-tax `pay_purchase_payment_with_audit(uuid, uuid)` signature is `SECURITY INVOKER` in Production and `SECURITY DEFINER` in Staging.
- Staging has a `finalize_sales_order_with_audit` overload with `p_tax_component_ids uuid[]`; Production does not.
- Some shared signatures have different function-body hashes or security mode and need a full source diff before any replacement.

These findings are especially sensitive because `SECURITY DEFINER` changes the privilege boundary. Do not copy function definitions or change security mode without reviewing the function body, explicit authorization checks, owner, search_path, and EXECUTE grants.

### Current advisor results

- Both projects: leaked-password protection disabled.
- Both projects: multiple permissive policies on tenant access/profile/scope and tenant selection tables.
- Production only in this advisor run: duplicate identical index on `public.sales_orders` (`sales_orders_tenant_id_id_key` and `sales_orders_tenant_id_id_uidx`).

No advisor finding was auto-fixed. Duplicate index removal and policy consolidation are separate maintenance tasks and must be tested before applying.



## Source-level review of critical RPCs and triggers (23 Dec 2026)

### Payment and sales finalization RPCs

The source-level review confirms the following:

- The no-tax `pay_purchase_payment_with_audit(uuid, uuid)` in Production is SECURITY INVOKER. Staging keeps that signature as a SECURITY DEFINER wrapper that delegates to the three-argument tax-aware overload.
- The Staging tax-aware payment overload checks active tenant membership, locks the payment request and project, verifies evidence, verifies that selected tax IDs were enabled on the PO, computes additions/withholding/net payout, updates the payment, writes tax snapshots, posts the net cash-ledger debit, and writes an audit record.
- The Staging sales-finalization overload with tax component IDs checks active Sales membership (or Superadmin) and `transaction.post_recognition`, validates selected AR tax assignments, calculates additions/withholding and stores tax-line snapshots.
- The Staging two-argument/legacy sales-finalization overload delegates to the newer overload with an empty tax list. The wrapper is SECURITY DEFINER, so its EXECUTE grants and delegated authorization path must be retained exactly if ported.
- Reviewed SECURITY DEFINER RPCs have ACL entries for `postgres` and `service_role`, not `PUBLIC`/anon/authenticated. This is an important boundary: do not broaden EXECUTE grants in a Production migration.
- The DP pay/reject functions currently have service-role-only execution ACLs. Their SQL bodies validate workflow state, project cash, transfer evidence, supplier receivable blocks, and PO consistency. Because they accept `p_actor_user_id` as a parameter, the server route that invokes them must authenticate the session and derive the actor ID from the verified session—not accept an arbitrary client-supplied actor ID. Confirm this in the application route before release.

### Trigger review

- Tenant isolation triggers use SECURITY INVOKER and enforce immutable tenant IDs, parent-row tenant consistency, and active tenant membership for actor IDs.
- Cash synchronization triggers and purchase-return credit creation use SECURITY DEFINER with fixed `search_path = public, pg_temp`; their function ACLs are limited to postgres/service_role. These are intentional privileged trigger paths and should be reviewed as trigger-only dependencies, not exposed as RPC endpoints.
- Staging has an additional `close_purchase_request_after_full_rejection` trigger on `purchase_receipts`; Production does not. It closes a PO after a receipt is fully rejected. This is a business behavior difference and must be explicitly included or excluded in release acceptance criteria.
- The quarantine guard and cash synchronization trigger definitions need exact body comparison before porting. Do not replace a trigger function solely because its name matches.

### Constraint/index/trigger inventory status

A full inventory query has now been run for constraints, indexes, and user triggers on the purchase, supplier, sales, customer, and project cash feature tables. The result is large and contains both missing objects and differing definitions; it must be reduced to a per-object diff and reviewed before authoring DDL. The earlier duplicate `sales_orders` index finding remains a separate cleanup item, not part of the feature release.

### Security implications

The absence of RLS policies on the feature tables listed above is fail-closed for direct row access, but broad `anon`/`authenticated` table grants on several such tables are unnecessary. For each table, release design must decide whether it is:
1. service-role/RPC-only (revoke public-role table grants, keep RLS enabled, no authenticated policy), or
2. directly accessed by authenticated users (write explicit tenant- and permission-scoped policies and only the required grants).

Do not apply blanket policies. Validate every frontend query and server-side route against the intended access model.

### Storage inventory (read-only)

Bucket metadata is almost aligned, but Staging has one additional private bucket: `purchase-down-payment-evidence` (10 MiB limit; PDF/JPEG/PNG). Production does not have this bucket. All listed business-evidence buckets are private; `tenant-branding` is public.

Object inventory at audit time:
- Production: 65 objects across its buckets.
- Staging: 29 objects, including 7 objects in `purchase-down-payment-evidence`.

These object counts and byte totals are inventory only, not a backup. Production Storage contains live evidence files not present in Staging. Do not copy Staging objects over Production, and do not delete or replace Production objects during schema release. The catalog query returned no explicit `storage` schema policies; confirm the actual Storage API access path and object policies in the Dashboard before any bucket/policy change. A database restore point does not prove these object bytes are recoverable.

### Updated release gate

The RLS/policy inventory is now confirmed for the listed feature tables, but this is not a complete all-schema policy audit. Exact full-catalog function source comparison, all table/column/constraint/index differences, Storage bucket/object policy verification, and a fresh backup restore-point check remain outstanding. Production remains **NO-GO** for migration/deployment.

## Audit status

- Schema and migration inventory: completed at high-level.
- Critical feature-table and column checks: completed.
- Focused feature-area RLS/policy inventory and function metadata: completed; full source-level function diff and all-schema trigger/policy diff: pending.
- Fresh backup and Storage backup verification: pending.
- Production migration authoring/testing: not started.
- Production deployment: not performed.


## Additional application-route and Storage verification (23 Dec 2026)

### DP and supplier-receivable server actions

Reviewed the Staging source at commit `133ce2d52c2180621448f01d6cc280587606ee78`:

- `lib/auth/authorization.ts` obtains the user through `supabase.auth.getUser()`, resolves active tenant membership and active tenant access profile server-side, and derives the actor user ID from that verified Auth user. Tenant identity is validated against active membership; it is not trusted from an action argument.
- `requireAnyRole()` rejects Platform Owner for tenant operations, permits a verified tenant Superadmin, and checks assigned operational roles for members.
- `payPurchaseDownPayment`, `approvePurchaseDownPayment`, `rejectPurchaseDownPayment`, and `setSupplierReceivableDecision` each obtain the actor from `requireAnyRole`; none accepts a browser-supplied actor ID. They check the corresponding explicit permission for members and verify the target record against the active tenant. They also check project scope; approval/rejection/receivable decisions and relevant evidence uploads perform the additional project/warehouse checks where applicable.
- The DP RPC calls pass `actor.userId` from this server context. This satisfies the current route-level actor provenance requirement. Keep these RPCs reachable only through these server actions; do not expose their EXECUTE grants to browser roles.
- The five DP/receivable RPCs reviewed (`create_purchase_down_payment_request_with_audit`, `approve_purchase_down_payment_with_audit`, `reject_purchase_down_payment_with_audit`, `pay_purchase_down_payment_with_audit`, `set_supplier_receivable_decision_with_audit`) are SECURITY INVOKER, have fixed `search_path = public, pg_temp`, and have EXECUTE ACLs for `postgres` and `service_role` only. The SQL routines validate transaction state, PO/DP consistency, evidence presence, cash availability, and supplier-receivable status. They trust `p_actor_user_id` as a server-provided identity parameter, so the server-action authentication boundary above is a required dependency, not optional defense in depth.
- The approved-only allocation migration adds `status = 'Disetujui'` to the allocation query. This is the final business rule; the earlier permissive allocation version must not be replayed as a Production intermediate state.
- One reviewed behavior needs explicit product sign-off in the release checklist: the current payment action accepts both Cashier and Finance roles, while DP approval/rejection are Cashier-only (Superadmin remains an administrative bypass).

### Focused object-level differences

The latest catalog query confirms concrete schema differences beyond missing tables/columns:

- Staging adds a tenant-composite foreign key from `project_cash_ledger(tenant_id, purchase_down_payment_id)` to `purchase_down_payment_requests(tenant_id, id)`.
- Staging extends `project_cash_ledger_source_check` so exactly one source may be set among the original four sources plus `purchase_down_payment_id`. Production still permits only the original four sources.
- Staging adds a partial unique index on `project_cash_ledger(tenant_id, purchase_down_payment_id)` where the DP ID is not null, preventing duplicate cash-ledger postings for one DP.
- Staging adds tenant-composite unique indexes on several purchase parent tables to support tenant-safe foreign keys, and adds supplier-receivable allocation indexes/constraints. These must be reviewed with their associated FK definitions and existing live rows before porting.
- Staging's `purchase_requests_status_check` includes `Draft`; Production's does not. The Production constraint cannot be replaced until the Draft workflow and all existing statuses are explicitly accepted.
- Staging's `sales_orders_ar_amounts_check` has a different definition supporting tax additions/deductions. This is a separate AR feature dependency and must be migrated together with its tax snapshots and RPCs.
- The Production duplicate `sales_orders_tenant_id_id_key` / `sales_orders_tenant_id_id_uidx` index issue remains separate from feature work; do not remove either as part of the release migration without a standalone tested cleanup.

### Trigger and function comparison

- The tenant-isolation trigger function hash and its trigger definitions on the shared purchase/project-cash/sales tables match between the two projects in this focused query.
- The cash reversal synchronization trigger definition and function hash match between projects.
- Staging alone has `trg_close_purchase_request_after_full_rejection` on `purchase_receipts`, executing `close_purchase_request_after_full_rejection()`. Its function is SECURITY INVOKER with fixed search path and service-role-only direct EXECUTE ACL. This is an additional business trigger, not a generic schema object.
- The reviewed DP functions are absent from Production, as expected from the missing feature. Staging's `pay_purchase_payment_with_audit(uuid, uuid)` is SECURITY DEFINER, while Production's same signature is SECURITY INVOKER. Both have service-role-only EXECUTE ACLs in the current catalog snapshot. Do not change the Production security mode without a separately reviewed function-body diff and isolated test.

### Storage API catalog verification

A fresh read-only SQL inventory was run against `storage.buckets`, `storage.objects`, and `pg_policies`:

- RLS is enabled on both `storage.buckets` and `storage.objects` in both projects.
- The query returned no explicit policies in the `storage` schema in either project. Both relations nevertheless have table-level grants to `anon` and `authenticated`; with RLS enabled and no policies, direct row-level access is fail-closed. Service-role server operations remain privileged. The public `tenant-branding` bucket is a distinct public-read exception at the Storage bucket layer.
- Staging alone has the private `purchase-down-payment-evidence` bucket (10 MiB, PDF/JPEG/PNG), with 7 objects. Production has no corresponding bucket.
- Current SQL object counts: Production 65; Staging 29. This confirms the earlier inventory count. Production's 65 objects are live evidence and must not be replaced by Staging content.
- This catalog query does not prove recoverability, retention, versioning, or a point-in-time Storage restore. Dashboard-level Storage backup/export evidence is still required before release.

### Revised disposition

The focused DP server-action actor provenance check passed source review. This does not change the overall release gate: Production remains **NO-GO**. A fresh Production database restore point and separate Storage Objects backup are still unverified; a complete cross-schema catalog/function diff, Storage operational backup evidence, and isolated Production-clone migration/rollback test remain outstanding. No database mutation, migration, data copy, Storage mutation, or deployment was performed in this follow-up.


## Fresh Production database backup evidence supplied by user (23 Dec 2026)

The user supplied a Supabase Dashboard screenshot for project `BELANJA`, environment `main (PRODUCTION)`, Database → Backups → Scheduled backups. The latest visible physical backup is `22 Dec 2026 22:32:50 (+0000)`, equivalent to `23 Dec 2026 05:32:50 WIB`. The screenshot also shows daily scheduled physical backups and earlier daily points (21 Dec through 16 Dec).

This satisfies the evidence requirement that a recent scheduled Production database backup exists as of the screenshot. It does **not** demonstrate that a restore has been executed or validated. It also explicitly confirms Supabase scheduled database backups do not include Storage objects. Therefore:
- Database backup presence: **verified from user-supplied Dashboard screenshot**.
- Restore procedure / restored-clone integrity: **not yet tested**.
- Storage object backup/export and recoverability: **still unverified**.
- No restore action was initiated from the screenshot; no live Production state was changed.
