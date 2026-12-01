# BELANJA Development Bootstrap Gap Inventory — 2026-12-01

## Read-only comparison

| Item | Production | Development |
|---|---:|---:|
| Public application tables | 56 | 0 |
| Supabase migration history entries | 101 | 0 |
| Public routines / functions | 86 overloads | No application schema baseline |
| Public RLS policies | 157 | 0 |
| Public indexes | 164 | 0 |
| Public triggers | 44 | 0 |
| Public constraints | 319 | 0 |
| Public foreign keys | 225 | 0 |
| Storage buckets | 9 | 0 |
| Custom `ensure_rls` event trigger | Enabled | Enabled |

Development has the Auth account `sentralogis@gmail.com` already created. Its last sign-in was null at the previous read-only audit. The schema baseline must not copy Production Auth users or operational business data.

## Production Storage buckets
Production has eight private buckets and one public bucket:
- Private: `cashier-fund-evidence`, `expense-billings`, `expense-payment-evidence`, `inventory-lot-quarantine-evidence`, `purchase-payment-evidence`, `purchase-receipt-evidence`, `sales-buyer-ba-evidence`, `sales-settlement-evidence`.
- Public: `tenant-branding`.

The uploaded schema-only export excludes bucket metadata and objects. Development currently has no Storage buckets. Recreate bucket metadata/configuration only after the schema baseline is validated. Do not copy Production object contents.

## Development-only security drift
The `ensure_rls` event trigger is enabled in both projects and runs `public.rls_auto_enable()` after DDL. However, Development grants EXECUTE to PUBLIC, `anon`, and `authenticated`, while Production grants only to `postgres` and `service_role`. See `DEVELOPMENT_PRODUCTION_RLS_EVENT_TRIGGER_DRIFT_2026-12-01.md`.

## Tenant bootstrap
The Production multi-tenant foundation migration expects an Auth user with email `sentralogis@gmail.com`, then seeds:
- a Platform Owner record;
- tenant slug `mbsolutions`, name `MBSolutions`;
- a platform audit event for tenant creation.

The Development Auth user exists, but the Development public schema is empty. After schema restoration, bootstrap only this intended Owner and tenant relationship. Do not import Production tenant memberships, business data, audit history, or Auth identities.

## Disposition
Development is not currently a usable duplicate of the tested BELANJA database schema. It is a clean application-schema target with a pre-existing Auth user and an enabled RLS event trigger. Build and validate the final schema baseline first; then align the event-trigger ACL, create the nine bucket definitions, and seed the MBSolutions Owner/tenant. No database changes were made during this inventory.
