# BELANJA Migration Reconciliation — 2026-12-01

## Scope and safety
This report records a read-only comparison of GitHub `main` and the Supabase Production/Development migration metadata. No database schema, data, Auth configuration, Storage objects, deployment, or Production resource was changed during this audit.

## Corrected version-level baseline
Supabase migration identity is the **version timestamp**, not the filename slug. The correct comparison is:
- GitHub `main`: 92 SQL migration files, 88 unique timestamps.
- Supabase Production: 101 migration history entries, 101 unique timestamps.
- Shared timestamps: 31.
- Production-only timestamps: 70.
- GitHub-only timestamps: 57.
- Four duplicate timestamp groups in GitHub: `20261123143000`, `20261123144500`, `20261123173000`, `20261127233000`.
- Supabase Development: 0 migration history entries and 0 public application tables at audit time.

The earlier name/slug comparison (16/6) is not a valid measure of migration drift and must not be used as the reconciliation basis.

## Production schema baseline
Read-only inspection of Production reported:
- 56 public base tables; all 56 have RLS enabled.
- 86 public routines.
- 157 public RLS policies.
- 9 Storage buckets.

## Duplicate version groups and SQL review

### `20261123143000`
1. `create_expense_category_and_uom_masters.sql`
2. `seed_shared_sales_expense_categories.sql`

The seed inserts into `public.expense_categories`, created by file 1. Preserve create-before-seed order.

### `20261123144500`
1. `allow_sales_expense_audit_actions.sql`
2. `fix_expense_document_delete_definer.sql`

Separate changes: audit action constraint expansion and replacement of the expense-document delete audit function. Keep deterministic order.

### `20261123173000`
1. `allow_purchase_cash_ledger_and_close_request.sql`
2. `create_cashier_fund_request_and_project_balance.sql`

The first file alters `project_cash_ledger` and references `purchase_payment_request_id`; the second creates fund-request / project-cash-ledger structures if absent. This pair requires full dependency verification against earlier migrations and Production schema before renumbering or applying. Do not blindly split or reorder.

### `20261127233000`
1. `allow_blank_ap_item_description.sql`
2. `ap_optional_item_description_constraint.sql`

These are not interchangeable. The first relaxes the description constraint for all expense items. The second adds a trigger that permits blank descriptions only for AP v2 while retaining the legacy non-blank rule, then replaces the check constraint. The safe intended final state appears to be the second migration's trigger-based rule. Validate final trigger/constraint state and test AP v2 plus legacy inserts/updates.

## Migration drift disposition
The 70 Production-only timestamps and 57 GitHub-only timestamps are substantial drift. They cannot be reconciled by renaming filenames. An earlier attempt to recover missing SQL through the current GitHub path history did not recover the missing Production migration sources. An open GitHub PR discussion also records that the four cashier/AP migration timestamps in PR #5 do not match the equivalent Production migration timestamps.

Do not assume that a timestamp present in one list is equivalent to another migration by name or feature description. Each candidate must be matched by SQL effects and resulting schema objects.

## Recommended safe strategy
1. Do not replay the current 92-file folder into empty Development.
2. Obtain a schema-only export/baseline from Production through a supported Supabase backup/schema export workflow, without copying operational data or auth users.
3. Compare that schema baseline with GitHub `main` and the 92 migration files; recover historical SQL from backup/PR artifacts where possible.
4. Create a clean, unique, replayable baseline migration sequence on a dedicated branch. Preserve migration history as documentation; do not rewrite Production history to make counts match.
5. Validate from a clean local Supabase instance, including AP v2 and legacy expense-item cases, tenant RLS, triggers, grants, RPC privileges, and Storage policies.
6. Apply the validated baseline to the empty Development project only, then compare tables, columns, constraints, indexes, routines, triggers, policies, grants, and buckets against the agreed baseline.
7. Only after successful database verification, point Vercel Preview to Development and test login/tenant flows.

A schema-only baseline must exclude live business rows and auth user credentials. If the supported export path is unavailable through the connected tools, obtain the schema dump from Supabase Dashboard/CLI rather than fabricating SQL from catalog summaries.

## Security observations (not modified)
- Development linter reports `public.rls_auto_enable()` as SECURITY DEFINER and executable by `anon` and `authenticated`. Its definition is an event trigger that enables RLS on newly created public tables. Investigate ownership, event-trigger binding, and grants before changing it.
- Production linter reports leaked-password protection disabled, a duplicate index on `sales_orders`, and multiple permissive policies on four tenant-related tables. These are follow-up hardening items, not migration-reconciliation edits.

## Current disposition
**STOP before applying migrations.** The current GitHub migration folder is not a safe replay source for the empty Development database. Use a schema-only Production baseline plus explicit GitHub reconciliation, then bootstrap Development only. Production remains untouched.
