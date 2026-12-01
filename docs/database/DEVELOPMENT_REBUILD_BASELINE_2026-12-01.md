# BELANJA Development Rebuild Baseline — 2026-12-01

## Status

This branch is a preparation branch only: `chore/migration-reconciliation`.
No Production or Development database objects, rows, Auth users, Storage objects, or Vercel settings were changed by this work.

The Production schema export supplied for this task is a schema-only dump (542,180 bytes). It contains the final `public` schema definitions, but it is not a complete Supabase project backup and is not yet a clean, locally validated rebuild artifact.

## Verified Production public-schema inventory

- 56 public tables; all 56 have RLS enabled.
- 86 function overloads (72 unique function names).
- 157 RLS policies.
- 164 indexes, 44 table triggers, 319 constraints, and 225 foreign keys.
- 16 public sequences.
- 4 extension declarations: `pg_stat_statements`, `pgcrypto`, `supabase_vault`, and `uuid-ossp`.

The dump does not include Supabase-managed Storage schema/bucket records, Storage objects, or the `ensure_rls` event trigger. It also does not contain business rows or Auth credentials.

Current Development was rechecked read-only: 0 public tables, 0 Storage buckets, no migration records, one existing Auth user `sentralogis@gmail.com`, and an enabled `ensure_rls` event trigger. The Development trigger function ACL is currently too broad (it allows `anon` and `authenticated` to execute it); Production denies those roles and grants execution only to `service_role` and `postgres`. The overlay corrects this drift.

## Files

- `supabase/baselines/20261201_development_rebuild_overlay.sql`
  - Restores the `ensure_rls` event trigger, which Production defines for `ddl_command_end` on `CREATE TABLE`, `CREATE TABLE AS`, and `SELECT INTO`.
  - Aligns the event-trigger function ACL with Production: execute granted to `service_role`, not `anon` or `authenticated`.
  - Corrects Fund Request execution to allow `0 < executed_amount <= request_amount`, in both the table constraint and RPC.
  - Must run only after the public schema baseline has been restored in Development.
  - Must not be applied to Production.
- `supabase/baselines/20261201_development_storage_buckets.sql`
  - Creates or aligns the nine bucket metadata records only; it does not copy any objects.
  - Keeps eight evidence buckets private and the tenant logo bucket public.
- `supabase/baselines/20261201_development_platform_owner_bootstrap.sql`
  - Links the existing Development Auth identity `sentralogis@gmail.com` to `platform_owners` and creates the required active `user_access_profiles` row with an empty operational-role list.
  - Does not create a tenant or a tenant Superadmin. The Platform Owner console creates MBSolutions and then a separate tenant Superadmin account.

## Fund Request rule correction

The current Production constraint requires `executed_amount >= request_amount`, and the current RPC rejects any amount below the request. The staged release-branch RPC in PR #5 already changes the function to enforce the ceiling, but by itself it is incomplete because the table constraint still rejects a lower execution amount. The overlay fixes both layers.

## Storage reconstruction requirements

Production currently has nine buckets:

| Bucket | Access | Limit | Content types |
|---|---|---:|---|
| `cashier-fund-evidence` | private | 10 MB | PDF, JPEG, PNG |
| `expense-billings` | private | 10 MB | PDF, JPEG, PNG |
| `expense-payment-evidence` | private | 10 MB | PDF, JPEG, PNG |
| `inventory-lot-quarantine-evidence` | private | 10 MB | JPEG, PNG, WebP |
| `purchase-payment-evidence` | private | 10 MB | PDF, JPEG, PNG |
| `purchase-receipt-evidence` | private | 10 MB | PDF, JPEG, PNG |
| `sales-buyer-ba-evidence` | private | 10 MB | PDF, JPEG, PNG |
| `sales-settlement-evidence` | private | 10 MB | PDF, JPEG, PNG |
| `tenant-branding` | public | 2 MB | PNG, JPEG, WebP |

Do not copy Production Storage objects into Development. The application currently uses server-side service-role operations for uploads and signed URLs for private evidence. Do not create broad `storage.objects` policies just because the Storage policy catalog is empty; validate the server-only pattern first.

## Bootstrap tenant

The Development Auth user `sentralogis@gmail.com` already exists. The minimum bootstrap still to be scripted and verified after schema restoration is:

1. Add that Auth user to `public.platform_owners`.
2. Create tenant `MBSolutions` with a stable slug.
3. Add the same user to `tenant_memberships` as `superadmin`.
4. Create the matching `tenant_user_access_profiles` row with only the minimum initial state required by the application.

Do not copy Production tenant, user, or business rows. Do not hardcode a generated tenant UUID. Resolve the Auth user by email at seed time and use the created tenant ID in dependent inserts. Before writing this seed, verify all app bootstrap queries and any required work-scope rows against the current application source.

## Required restore order and validation before applying to Development

Use the supplied `production-schema.sql` as a local-only input; it is not committed in this branch. Do not run the historical `supabase/migrations` folder against the empty Development project.

1. Restore the public schema export into a clean local Supabase database using the user's local Supabase CLI + Podman environment.
2. Apply `20261201_development_rebuild_overlay.sql`.
3. Apply `20261201_development_storage_buckets.sql`.
4. Apply `20261201_development_platform_owner_bootstrap.sql` after confirming the Development Auth identity exists.
5. Resolve any missing extensions, unsupported dump statements, dependency-order issues, and role/ownership statements locally.
3. Apply the overlay and verify:
   - all 56 tables have RLS enabled;
   - all policies, constraints, indexes, triggers, functions, grants, and sequences are present;
   - `ensure_rls` exists, is enabled, and has the Production-equivalent ACL;
   - a newly created test table in `public` has RLS automatically enabled;
   - Fund Request rejects zero, negative, and over-ceiling execution amounts, and accepts a positive amount below or equal to the request amount;
   - the nine Storage buckets exist with the listed visibility, size, and MIME settings;
   - the MBSolutions bootstrap can log in and resolve tenant branding.
4. Only after those checks pass, apply to the empty Development project and compare its catalog against the validated local baseline.
5. Use Vercel Preview against Development for login and tenant-flow testing. Keep Production untouched.

## Current limitation

The available execution environment for this preparation does not have Docker or Podman installed, so the local restore test cannot be run here. The user has Podman available on their own machine. Do not bypass this validation by applying the raw dump directly to the Development project.
