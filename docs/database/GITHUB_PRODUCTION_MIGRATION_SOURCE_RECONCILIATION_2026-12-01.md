# BELANJA Migration Source Reconciliation — 2026-12-01

## Scope
Read-only comparison of:
- Supabase Production migration history (`zguzjoqmghmmviyixecz`);
- GitHub `main` migration directory;
- the open PR #5 branch `feature/cashier-fund-dashboard`;
- the uploaded schema-only Production export.

No Production or Development database objects, data, Auth settings, Storage objects, or deployments were changed.

## Correct counts: timestamp identity and source-name identity are different views

### Timestamp comparison (Supabase migration identity)
- Production: 101 unique migration versions.
- GitHub `main`: 92 SQL files, 88 unique timestamps.
- Same timestamps: 31.
- Production-only timestamps: 70.
- GitHub-only timestamps: 57.
- Four duplicate GitHub timestamp groups: `20261123143000`, `20261123144500`, `20261123173000`, `20261127233000`.

### Name comparison (source lineage aid, not Supabase migration identity)
- Production: 101 unique migration names.
- GitHub `main`: 92 files, 91 unique names.
- Shared unique names: 85.
- Shared names with the same timestamp: 31.
- Shared names with different timestamps: 54.
- Production-only names: 16.
- GitHub-only names: 6.
- GitHub contains a duplicate name: `allow_purchase_return_audit_entity_type`, at timestamps `20261125155803` and `20261125231000`.

Names are useful for finding likely source counterparts, but Supabase still identifies applied migrations by version timestamp. A same-name/different-timestamp file is not automatically safe to replay, and a different-name file is not automatically a different SQL change.

## Production-only migration names

These 16 names exist in Production history but not in GitHub `main`:
1. `create_user_work_scopes_and_permission_overrides`
2. `allow_fund_request_correction_and_ledger_reversals`
3. `add_full_sales_order_settlement`
4. `allow_sales_settlement_audit_events`
5. `sales_invoice_deductions_and_net_settlement`
6. `sales_settlement_evidence_fields`
7. `allow_invoice_deduction_audit_events`
8. `unique_invoice_deduction_master_codes`
9. `add_estimated_purchase_value`
10. `fix_purchase_return_receipt_unique_conflict`
11. `ap_simple_bank_transfer`
12. `cashier_fund_settlement_and_ap_evidence`
13. `fix_cashier_settlement_ledger_source`
14. `lock_project_for_cashier_settlement`
15. `index_expense_payment_fund_request_fk`
16. `ap_cashier_full_payment_only`

## GitHub-only migration names

These six names exist in GitHub `main` but not in Production history:
1. `add_sales_buyer_ba_finalization`
2. `enforce_tenant_data_isolation`
3. `tenant_branding`
4. `allow_unpaid_nonrejected_lots_in_sales`
5. `allow_purchase_receipt_inspected_audit_action`
6. `allow_blank_ap_item_description`

The two AP description files at timestamp `20261127233000` are separate files with the same timestamp. The trigger-based `ap_optional_item_description_constraint` file is the final rule in GitHub `main`; do not blindly replay both duplicate-version files.

## Recovery from PR #5 branch

The open PR #5 head branch `feature/cashier-fund-dashboard` contains SQL source for five Production-only migration names:
- `ap_cashier_full_payment_only` at the exact Production version `20261130093501`;
- `cashier_fund_settlement_and_ap_evidence`;
- `fix_cashier_settlement_ledger_source`;
- `lock_project_for_cashier_settlement`;
- `index_expense_payment_fund_request_fk`.

The four cashier-settlement files use candidate versions `20261130170000` through `20261130173000`, whereas Production records the equivalent names at `20261130080639`, `20261130080822`, `20261130080849`, and `20261130080919`. Keep the SQL source, but do not rewrite Production history or replay these into Development until the final baseline plan determines the correct order and whether they are already represented in the schema baseline.

The remaining 11 Production-only migration sources were not found in the current `main` tree or the PR #5 head tree during this pass. The schema-only export does preserve the final public schema objects, including objects introduced by some of these missing migrations, but it does not preserve their historical data transformations.

PR #5 also contains `20261130174000_fund_request_execution_ceiling.sql`. This is not in Production migration history. It changes the RPC's validation but does not alter the table constraint. A read-only query of Production confirms `fund_requests_check` still requires `executed_amount >= request_amount` when status is `Selesai`. Therefore that staged migration alone cannot implement an execution amount below the request ceiling. Any Development implementation must correct both the RPC validation and table constraint, then test positive, zero, below-ceiling, equal-to-ceiling, and above-ceiling values. Do not apply this to Production as part of this audit.

## Concrete replay blocker in GitHub main

The Production-only migration `create_user_work_scopes_and_permission_overrides` is absent from GitHub `main`, while later GitHub migrations/functions refer to `public.user_work_scopes` and `public.user_permission_overrides`. The Production schema export confirms both tables exist. A clean replay of the current `main` migration folder therefore cannot be treated as a complete authoritative reconstruction without recovering or explicitly defining these missing table definitions.

## Data transformations found in GitHub SQL

Several GitHub migrations contain DML/backfill logic in addition to schema changes. Examples verified from source:
- `add_customer_billing_and_warehouse_addresses`: copies legacy `customers.address` values into `billing_address`.
- `create_inventory_lots_from_purchase_receipts`: backfills inventory lots from accepted receipt movements and links movements to lots.
- `add_cost_classification_to_expense_categories`: updates existing expense categories and seeds/updates classification.
- `create_multi_tenant_platform_foundation`: requires an existing Auth user with email `sentralogis@gmail.com`, then seeds Platform Owner and tenant `mbsolutions` / `MBSolutions`.
- `enforce_tenant_data_isolation`: assigns tenant IDs to existing application rows and creates tenant memberships from legacy access profiles.
- `add_tenant_scoped_access_profiles`: backfills tenant-specific access profiles, scopes, and permission overrides from legacy tables.
- `finance_cash_ledger_foundation`: backfills finance cash ledger entries from existing settlements, fund requests, and project cash ledger rows.

These transformations are appropriate to analyze in their historical Production context. They must not be run blindly against a fresh Development database or copied with Production business rows.

## Baseline implications

A safe Development baseline must not be “replay all 92 files.” The schema-only export can be the source for final `public` objects, but it needs an explicit reconciliation layer:
1. Preserve the exported final public tables, columns, constraints, indexes, functions, triggers, policies, grants, and extensions.
2. Restore Supabase-managed items omitted from `pg_dump`: Storage bucket metadata and the custom `ensure_rls` event trigger. Recheck Storage bucket configuration and server-mediated access after restore.
3. Preserve the application bootstrap separately: Development already has the Auth user `sentralogis@gmail.com`; the MBSolutions tenant and Platform Owner row must be seeded deliberately after the schema is present.
4. Do not replay historical data backfills against Production data. Development starts without operational business rows; seed only the intended tenant/bootstrap records and safe reference masters.
5. Reconcile the 11 unrecovered Production migration sources against final schema objects and application code. The schema export captures final definitions, but missing source logic may still contain constraints or semantic behavior that must be explicitly tested.
6. Validate a clean local restore before applying anything to Development. Production remains read-only.

## Current disposition
**No migration is authorized for application yet.** The next work is a schema-object and behavior matrix: each exported table/function/trigger/policy is mapped to GitHub source or marked as Production-only/recovered-from-PR, followed by clean local restore and functional tests. Development remains unchanged until that validation passes.
