# BELANJA Production Storage & Privileged Function Audit — 2026-12-01

## Scope and safety
Read-only follow-up against Supabase Production project `zguzjoqmghmmviyixecz`, using catalog queries and GitHub `main` source inspection. No database, Storage, Auth, deployment, or application resource was changed.

## Storage findings
- 9 buckets exist. Eight are private; `tenant-branding` is public.
- Bucket object counts at audit time:
  - `cashier-fund-evidence`: 4
  - `expense-billings`: 4
  - `expense-payment-evidence`: 6
  - `inventory-lot-quarantine-evidence`: 0
  - `purchase-payment-evidence`: 6
  - `purchase-receipt-evidence`: 16
  - `sales-buyer-ba-evidence`: 3
  - `sales-settlement-evidence`: 3
  - `tenant-branding`: 1
- All inspected Storage tables have RLS enabled; `storage.objects` has no catalog RLS policies. `anon` and `authenticated` have table-level DML grants on `storage.objects`, but with RLS enabled and no policies, those grants do not independently authorize row access.
- This appears consistent with the current application architecture, not necessarily a defect: reviewed upload/download flows use the server-side `createAdminClient()` (service role) for Storage operations. Private evidence is exposed through short-lived signed URLs generated server-side. The company-logo action uploads to the public `tenant-branding` bucket through the admin client and stores the public URL on the tenant row.
- Relevant source reviewed:
  - `app/dashboard/profil-perusahaan/actions.ts`: Owner guard, admin client upload, public URL generation.
  - `app/dashboard/pengeluaran/actions.ts`: admin-client uploads, signed URLs, and deletion for expense evidence.
  - `app/dashboard/pembelian/actions.ts`: admin-client uploads for purchase receipt/payment and quarantine evidence.
  - `app/dashboard/persediaan/page.tsx`: signed URLs generated server-side for quarantine evidence.
  - `docs/phase-0c/rbac/USER_SCOPE_PERMISSION_STORAGE_REVIEW.md`: records the intended server-side service-role pattern and prohibition on exposing service credentials to the browser.
- Therefore, do not add broad Storage policies merely because `pg_policies` is empty. First preserve and verify the server-only access pattern and ensure every server action validates tenant, user, and permission before using the admin client.

## Privileged function findings
- Production has an enabled `ensure_rls` event trigger on `ddl_command_end`, invoking `public.rls_auto_enable()`.
- The function is `SECURITY DEFINER` with `search_path = pg_catalog`; it enables RLS on newly created tables in `public`.
- Its current ACL is `postgres=X/postgres, service_role=X/postgres`. The latest direct privilege checks show `anon` and `authenticated` cannot execute it. This supersedes the earlier linter-based concern that the function was executable by those roles.
- All 24 Production `public` SECURITY DEFINER routines enumerated in this audit returned false for `anon` and `authenticated` execute privilege. Their ACLs were restricted to `postgres` and, where applicable, `service_role`.

## Export limitation
The uploaded `pg_dump` schema-only export does not include Supabase-managed Storage schema definitions, bucket records, Storage policies, or event-trigger definitions. Those were separately inspected through read-only catalog queries. The Storage migration history table currently reports 81 entries; these are Supabase-managed Storage migrations, not BELANJA application migrations.

## Disposition
No Production changes recommended as part of migration reconciliation. Treat the current Storage design as server-mediated. During clean Development bootstrap, recreate bucket metadata and verify server-side upload, signed-download, delete, tenant-boundary, and public-logo read flows. Do not copy Production object contents into Development unless separately authorized.
