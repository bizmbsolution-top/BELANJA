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
  - Adds a tenantless global-profile path only for subjects already registered in `platform_owners`, written by `postgres`/`service_role`, with empty operational roles and no tenant memberships/profiles. Ordinary tenant trigger checks are preserved.
  - Restricts Platform Owner registry writes to trusted administration, retaining authenticated SELECT under its existing self-select RLS policy.
  - Runs atomically and must precede the Platform Owner bootstrap in Local/Development.
  - Must run only after the public schema baseline has been restored in Local/Development.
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

## Platform Owner and tenant bootstrap order

Platform Owner uses the designated Auth identity `sentralogis@gmail.com`.
It is a global platform identity: `user_access_profiles.tenant_id IS NULL`,
empty operational roles, and no tenant membership or tenant access profile.
Authority comes from `platform_owners`, not an editable profile role or email claim.
A tenant Superadmin must be a separate Auth identity. Do not reuse the Owner
when inviting a tenant Superadmin; the platform server action rejects registered Owners.

1. After schema and overlay restoration, create/confirm the designated Auth
   identity through trusted Local/Development Auth administration. Do not insert
   credentials into SQL or copy Production Auth users. Its existence was observed
   in Development on 1 December; that observation does not establish Local state.
2. Run `20261201_development_platform_owner_bootstrap.sql` as `postgres` or
   `service_role`. It requires exactly one matching Auth identity, rejects any
   existing tenant membership/profile or tenant-scoped legacy profile, inserts
   the Owner registry row first, and then upserts the active global profile.
   The single DO statement is atomic; it never creates a tenant or membership.
3. Log in as Platform Owner and create `MBSolutions` through `/platform`.
4. Invite/create a different Auth identity as that tenant's Superadmin. The
   application creates its tenant membership and tenant access profile with the
   new tenant ID. Owner keeps a NULL tenant and no tenant operational roles.

Do not bootstrap Owner membership as a workaround for the trigger. Do not disable
RLS/triggers or widen tenant-profile policies. The overlay exception is scoped to
`public.user_access_profiles`, checks the subject's existing registry row, and
rejects a tenant or operational roles for that subject. It does not permit the
Owner to bypass the trigger for tenant transaction rows.

## Local rebuild package manifest - 2026-12-06

Package checkout: `C:/Users/sonad/projectQ/Belanja-wt-patch`.
Source repository: `bizmbsolution-top/BELANJA`, branch
`chore/migration-reconciliation`, pinned commit
`f710bc8d81de1b6687df542bc30c7a69ad8080aa`.
The existing checkout is detached at that commit; no branch or worktree was created.

All three companion SQL files were read from that GitHub commit and compared
with their existing local copies. Their base Git blob IDs match the pinned
commit. The bucket SQL matches after CRLF/LF normalization. Overlay and Owner
bootstrap intentionally retain the local Owner-conflict fix; do not overwrite
them with the unpatched GitHub versions. Preserve the related platform action,
error message, and corrected architecture documentation as part of this package.

| Input | Location | Provenance / package SHA-256 (raw file bytes) |
|---|---|---|
| Candidate public schema | `C:/Users/sonad/projectQ/Belanja/production-schema.sql` | External immutable candidate, not committed: `a42784af076312e81e5b0c3e284d16deffa0f9e9932e3c06a3de3e14a078f0bd` |
| Rebuild overlay | `supabase/baselines/20261201_development_rebuild_overlay.sql` | Base blob `6644f4532fd2eb46b5ec97ed88724421c1aead97` plus retained local fix; SHA-256 `c3a111d3b2406b04f638c217bf623d010e68158b1bb8bd3cebc80a6d49e64692` |
| Storage metadata | `supabase/baselines/20261201_development_storage_buckets.sql` | Base blob `7aab369db146058ff563a89701ed21f44dd3a75d`; SHA-256 `30a902bf3d90013fd4392eddaa6f4045360a29e59004987729b87e34fc89866d` |
| Owner bootstrap | `supabase/baselines/20261201_development_platform_owner_bootstrap.sql` | Base blob `81bf54faab338c54d118f915e70b2eebde331c7e` plus retained local fix; SHA-256 `fca95965d5b6f3f8b7a43cf9e84a655ce1d131016e2b2b3502843765f8f80bb8` |

Relative paths resolve from the package checkout. The schema remains at its
original external path; do not move or regenerate it. Its SHA-256 was identical
before and after package preparation. Companion hashes describe the current
Windows file bytes; line-ending conversion changes those hashes and must be
accounted for explicitly rather than mistaken for a different SQL source.

### Prerequisites before a separately authorized execution

- Confirm the intended isolated Local target and container/volume identity,
  runtime health, and an approved clean application schema. This package does
  not authorize replacing or clearing the existing Local volume.
- Verify Supabase-managed Auth and Storage schemas/tables, required roles,
  extensions, ownership permissions, and dump dependency/SQL compatibility.
  Storage metadata SQL does not create the managed Storage service/schema.
- Use an execution role with the privileges required for overlay ownership,
  ACL, and event-trigger statements. Do not assume the bootstrap's allowance
  for `service_role` means that role can apply the entire overlay.
- Auth Owner must resolve to exactly one `sentralogis@gmail.com` identity in
  Local before bootstrap; an identity observed in Development is not evidence
  that it exists in Local. Create it through trusted Auth administration, never
  by copying Production credentials or embedding credentials in SQL.
- The Owner identity must have no tenant membership, tenant access profile,
  or tenant-scoped/operational legacy profile. Bootstrap rejects such conflicts.
  Its registry insert precedes the NULL-tenant profile insert in the same atomic
  DO statement. No pre-existing tenant is required.

The files are complete for a Local-readiness review, not a successful rebuild.
No Local runtime checks, SQL execution, Auth creation, or bootstrap were performed
while preparing this package. Do not replay the historical 92-file migration
folder or add PR migrations already represented by the candidate schema.

## Required restore order and validation before applying to Development

Use the supplied `production-schema.sql` as an immutable local-only input; it is
not committed in this branch. Do not replay the historical migration directory.

The following is a future execution plan only. Complete the prerequisites above
and obtain separate authorization before executing database or Auth operations.

1. **Candidate schema:** restore the immutable `production-schema.sql` into the
   approved clean Local application schema, with its managed dependencies ready.
2. **Overlay:** apply the patched `20261201_development_rebuild_overlay.sql`
   once. It includes the tenantless Owner-profile guard, registry ACL, Fund
   Request correction and `ensure_rls` event-trigger binding in one transaction.
3. **Bucket metadata:** apply `20261201_development_storage_buckets.sql` to
   configure nine buckets. It copies no Storage objects or business data.
4. **Auth Owner identity:** create/confirm exactly one Local Auth identity for
   `sentralogis@gmail.com` using trusted Auth administration, without assigning
   it a tenant or operational role. Do not create a tenant as a prerequisite.
5. **Owner registry and global profile:** apply the patched
   `20261201_development_platform_owner_bootstrap.sql` as an allowed trusted
   database role. It first inserts `platform_owners`, then upserts the active
   `user_access_profiles` row with `tenant_id=NULL` and empty roles. It fails
   closed for missing/ambiguous Auth or an identity already belonging to a tenant.
6. **First tenant:** log in as Owner and register `MBSolutions` through
   `/platform`. The Owner remains outside tenant membership and transactions.
7. **Separate Tenant Superadmin:** invite/create a different Auth identity through
   the platform flow. Its tenant membership and tenant access profile use the
   tenant ID created in step 6. Registered Owners cannot be reused as Superadmins.

After this sequence, a separately authorized validation must check the restored
object inventory, Owner NULL-tenant profile, ordinary-user tenant isolation,
self-promotion rejection, Owner/Superadmin separation, auto-RLS, Fund Request
bounds, nine buckets, and login/tenant setup. Any Development rollout is a later
separate decision; keep Production and Vercel untouched.

### Source verification and remaining runtime validation

The Owner path returns before tenant inference only for a registered subject on
the global profile table, with a trusted database role, no tenant/operational
roles, and no tenant memberships/profiles. All original generic trigger logic,
including immutable tenant IDs, cross-tenant checks, membership validation and
unresolved-tenant rejection, is retained from the candidate dump. No SECURITY
DEFINER or self-registration RPC is added. Registry RLS is not widened.

These are source-level conclusions, not evidence of SQL execution. The overlay,
bootstrap and Auth/tenant flow still require an authorized isolated Local runtime
verification; no database changes or bootstrap execution were performed for this fix.

## Current limitation

The original 1 December preparation recorded that its execution environment had no Docker or Podman. That historical observation does not describe the current Local runtime. This package-preparation task did not inspect or start that runtime and did not validate a restore. Do not bypass Local validation by applying the raw dump directly to Development.
