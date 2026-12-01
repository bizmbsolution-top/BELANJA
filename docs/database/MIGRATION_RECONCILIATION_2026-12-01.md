# BELANJA Migration Reconciliation — 2026-12-01

## Scope and safety
This report records a read-only comparison of GitHub `main` and the Supabase Production/Development migration metadata. No database schema, data, Auth configuration, Storage objects, deployment, or Production resource was changed during this audit.

## Observed baseline
- GitHub `main`: 92 SQL migration files.
- Supabase Production: 101 migration history entries.
- Supabase Development: 0 migration history entries and 0 public application tables at audit time.
- Production public schema: 56 base tables, 86 routines, 157 RLS policies; all 56 public tables have RLS enabled; 9 Storage buckets.
- Four duplicate migration version groups exist in the GitHub folder.

## Duplicate version groups and SQL review

### `20261123143000`
1. `create_expense_category_and_uom_masters.sql`
2. `seed_shared_sales_expense_categories.sql`

Observed dependency: the seed inserts into `public.expense_categories`, created by file 1. Lexical filename order puts create before seed. Keep this dependency explicit in the corrected migration sequence.

### `20261123144500`
1. `allow_sales_expense_audit_actions.sql`
2. `fix_expense_document_delete_definer.sql`

These are separate changes: audit action constraint expansion and replacement of the expense-document delete audit function. Lexical order is not materially dependent based on the SQL reviewed, but should be retained for deterministic history.

### `20261123173000`
1. `allow_purchase_cash_ledger_and_close_request.sql`
2. `create_cashier_fund_request_and_project_balance.sql`

The first file alters `project_cash_ledger` and references `purchase_payment_request_id`; the second creates the fund-request / project-cash-ledger structures if absent. This pair requires full dependency verification against all earlier migrations and Production schema before renumbering or applying. Do not blindly split or reorder.

### `20261127233000`
1. `allow_blank_ap_item_description.sql`
2. `ap_optional_item_description_constraint.sql`

These are NOT interchangeable. The first relaxes the description constraint for all expense items. The second adds a trigger that permits blank descriptions only for AP v2 while retaining the legacy non-blank rule, then replaces the check constraint. The safe intended final state appears to be the second migration's trigger-based rule. The first migration may be an intermediate step but temporarily broadens the rule; validate the final trigger and constraint state and test AP v2 plus legacy inserts/updates.

## History reconciliation findings
Comparing migration names/slugs (not just timestamps):
- 16 Production history names do not have an exact matching migration filename slug in the current GitHub `main` folder.
- 6 GitHub migration slugs do not have an exact matching name in Production history.

These are name-level mismatches, not proof that the SQL is absent from the live schema. Several may be renamed, squashed, replaced, or applied under a different version. Recover the relevant Git history / PR source and compare SQL effects before deciding whether to restore, mark as reconciled, or create a forward-only migration.

## Safety gates before Development bootstrap
1. Recover source SQL (or a documented replacement mapping) for all 16 Production-only history names.
2. Explain the six GitHub-only migrations by comparing their SQL effects with Production schema and history.
3. Resolve duplicate versions in a dedicated branch while preserving dependency order and historical intent; do not rewrite `main` directly.
4. Validate migration sequence from a clean local Supabase database, including both AP v2 and legacy expense-item cases.
5. Compare resulting schema objects (tables, columns, constraints, indexes, routines, triggers, policies, grants, buckets) against Production baseline.
6. Only then apply the validated migration set to the empty Development project and verify login/tenant flows.

## Security observations (not modified)
- Development linter reports `public.rls_auto_enable()` as SECURITY DEFINER and executable by `anon` and `authenticated`. Its definition is an event trigger that enables RLS on newly created public tables. Investigate its ownership, event-trigger binding, and grants before revoking or changing it.
- Production linter reports leaked-password protection disabled, a duplicate index on `sales_orders`, and multiple permissive policies on four tenant-related tables. These are follow-up hardening items, not migration-reconciliation edits.

## Current disposition
**STOP before applying migrations.** The migration history cannot yet be safely replayed from the current 92-file folder because of the duplicate versions and unresolved history mismatches. Development remains untouched. Production remains untouched.
