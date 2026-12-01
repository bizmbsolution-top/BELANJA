# BELANJA Development vs Production RLS Event Trigger — 2026-12-01

## Scope
Read-only comparison of the custom event trigger and its function in Supabase Production (`zguzjoqmghmmviyixecz`) and Development (`sfnvznzzhgdlbzgydoma`). No settings, privileges, database objects, or data were changed.

## Both projects
Both projects have:
- Event trigger `ensure_rls`, event `ddl_command_end`, enabled.
- Function `public.rls_auto_enable()`.
- Function is `SECURITY DEFINER`.
- Function setting `search_path = pg_catalog`.
- Function definition is identical in both projects: it enables RLS on newly created tables in the `public` schema.

## Privilege drift
| Principal | Production EXECUTE | Development EXECUTE |
|---|---:|---:|
| PUBLIC | No | Yes |
| anon | No | Yes |
| authenticated | No | Yes |
| service_role | Yes | Yes |
| postgres owner | Yes | Yes |

Production ACL: `postgres=X/postgres, service_role=X/postgres`.

Development ACL: `=X/postgres, postgres=X/postgres, anon=X/postgres, authenticated=X/postgres, service_role=X/postgres`.

Development therefore has broader EXECUTE privileges than Production for this SECURITY DEFINER event-trigger function. This is a real Development-vs-Production privilege drift and aligns with the Development linter warning. The event trigger itself remains enabled in both.

## Recommendation
Do not remove or disable the event trigger: it automatically enables RLS on newly created public tables and is part of the database safety behavior.

Before Development is used for application testing, prepare a reviewed privilege-alignment migration to revoke EXECUTE from `PUBLIC`, `anon`, and `authenticated`, while retaining the required owner and `service_role` privileges. Apply only to Development after confirming the exact required grants and testing table creation/RLS behavior. Production remains unchanged.

## Export note
The uploaded `supabase db dump --db-url ... -f production-schema.sql` schema-only file contains the function definition but omits the custom event trigger definition. A Development bootstrap based on that export must explicitly account for the already-existing `ensure_rls` trigger rather than creating a duplicate.
