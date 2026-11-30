# AR Schema and Rollout Checklist

Status: implementation contract only. This is not a Supabase migration and has not changed the database.

## Business rules

- A new AR balance is created only when a buyer BA is finalized.
- Gross BA = accepted final weight x final price per kg.
- PPh is mandatory and comes from an active PPh master for the same tenant. Prefer one customer-specific rule; otherwise use one tenant-wide rule. If there is no applicable rule or more than one rule at the selected priority, finalization must stop with a clear configuration error.
- Do not assume 2% globally. The current MBSolutions data has one active customer-specific PPh rule at 2%; other MBSolutions customers currently have no generic PPh rule. This must be resolved by the tenant Owner before those customers can finalize a BA.
- Initial AR = gross BA - PPh.
- Due date = BA date + TOP days. TOP is a non-negative integer; TOP 0 means due on BA date and does not mean automatically paid.
- Outstanding = initial AR - posted receipts. Reject any receipt that exceeds outstanding.
- SCF, royalty, security and other company AP expenses never reduce AR.
- Existing `sales_order_settlements` and its audit/cash history remain legacy. Do not auto-convert, delete, or reinterpret them as new AR receipts.

## Required database changes

1. Add nullable snapshot fields to `sales_orders`: `payment_terms_days`, `pph_rate`, `pph_amount`, `initial_ar_amount`, and `due_date`. These are nullable for historical BA records and must be populated atomically for new BA finalizations.
2. Update `finalize_sales_order_with_audit` with the TOP argument used by the application. In the same transaction, resolve the PPh rule, calculate PPh and due date, snapshot all values, finalize the BA, and include the snapshot in audit data. Preserve the existing BA document, status, stock and tenant validations.
3. Create `sales_order_receipts` with tenant, sales order, positive amount, received timestamp, method, reference, notes, evidence metadata, actor and timestamps. Add indexes by (tenant_id, sales_order_id, received_at) and unique/idempotency protection where appropriate.
4. Create a single database RPC for posting a receipt. It must lock the sales order, validate tenant ownership and finalized BA, calculate posted receipts under that lock, reject amount > current outstanding, insert receipt and append audit event. It must not modify legacy settlement rows.
5. Add a Finance Cash Ledger credit source for each receipt, with idempotency on (tenant_id, source_type, source_id). Do not remove or change the legacy settlement trigger.
6. Enable RLS on the new table. Keep direct client access revoked in line with the existing service-role-only Finance ledger model; expose only the intended server-side RPC/action path. Explicitly restrict function execution grants and validate actor/tenant/permission/scope inside the privileged database boundary, not only in the UI.
7. Add evidence metadata only after the receipt row exists; ensure failed receipt posting removes the uploaded object and ensure a post-success metadata failure is recoverable without duplicating a receipt.

## Existing production findings (read-only audit)

- `sales_orders` currently has no TOP, PPh snapshot, initial AR, or due-date columns.
- `sales_order_receipts` does not exist yet.
- The current production `finalize_sales_order_with_audit` has no TOP parameter and does not create AR.
- The Finance ledger source check currently permits legacy `sales_order_settlement` credits but not `sales_order_receipt` credits.
- MBSolutions has one active customer-specific PPh master at 2%, but no tenant-wide PPh rule was found. Other customers must be configured before BA finalization; do not silently reuse the customer-specific rule.
- The current legacy settlement function permits only one settlement per BA and stores invoice deductions. It is not the partial-receipt workflow.

## Application rollout gates

- Update generated Supabase TypeScript types after the schema migration is prepared.
- Ensure BA finalization UI sends TOP and clearly surfaces PPh configuration errors.
- Keep the old settlement page available only for historical reconciliation until the new AR receipt workflow is live and verified; do not let both flows post cash for the same BA.
- Add automated tests for PPh rule precedence/ambiguity, TOP 0 and positive TOP, BA date arithmetic, multiple receipts, partial receipts, exact full settlement, overpayment rejection, concurrent receipt posting, tenant isolation, scope/permission rejection, audit, and one Finance ledger credit per receipt.
- Preview acceptance: finalize one controlled test BA, verify PPh and due date snapshots, post two partial receipts, verify outstanding and ledger credits, then test overpayment rejection. Use a dedicated test tenant/customer; do not create dummy entries in MBSolutions production.
- Production deployment requires a separate explicit approval for applying the reviewed migration. No production schema change is authorized by this checklist.

## Migration tooling note

The current workspace can read and update GitHub files and inspect Supabase through the connected tools, but it does not provide a local repository checkout or Supabase CLI. Per the Supabase migration workflow, the actual migration file must be created with `supabase migration new <name>` in the repository environment; do not invent a timestamped migration filename or apply SQL directly to production as a substitute.
