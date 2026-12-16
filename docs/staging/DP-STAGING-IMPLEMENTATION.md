# BELANJA Down Payment (DP) — Staging Implementation

Status: design baseline; no DP schema or transaction applied to Supabase.  
Target branch: `feature/purchase-down-payment-staging-20261216`  
Target database: `Belanja_Staging` (`fupysobjbzggxidrgfcu`)  
Production changes: prohibited during this work.

## Confirmed business requirements

1. DP is optional on a Purchase Order (PO). A PO without DP continues through the existing receipt and full-payment flow.
2. A DP request is linked to exactly one PO and appears in the Cashier queue.
3. Procurement creates the DP request, uploads supporting PO/condition breakdown and photos, and records the expected goods-arrival date.
4. Cashier opens the PO breakdown and supporting photos, verifies the request, and either pays the DP or rejects it.
5. Rejecting the DP also rejects/cancels the linked PO; it must not remain in the normal goods-arrival queue.
6. Transfer payment evidence is required and must be stored privately with tenant-scoped metadata.
7. Expected arrival requires H-1 and due-day reminders and an overdue state.
8. Accepted goods still go through the existing receipt evidence, accepted/rejected weight, lot, and stock workflow.
9. Final payable amount must account for the DP already paid and any eligible supplier receivable/credit. Supplier receivables must be deducted from the next payment to that same supplier. Cashier payment is blocked if the supplier refuses that offset.
10. **Procurement is authorized to record the supplier's acceptance or refusal of the receivable offset.** The decision must be explicit and auditable; do not infer acceptance. A refusal blocks Cashier payment where the offset is required.
11. All actions must be tenant-scoped, role/permission checked, audited, and tested in Staging before Production is considered.

## Existing implementation findings (read-only Staging audit)

- `complete_purchase_receipt_with_supplier_credit_and_split_with_a` currently creates the full payment request after accepted-weight calculation and applies only existing `purchase_return_supplier_credits`.
- `pay_purchase_payment_with_audit` locks the payment request, requires transfer evidence, checks Project cash balance, marks it paid, and inserts a `project_cash_ledger` debit.
- `project_cash_ledger` currently enforces exactly one source among fund request, expense, purchase payment request, and expense payment. A DP ledger source must be added without weakening that invariant.
- `audit_logs` has strict action/entity CHECK constraints; DP-specific audit events require an intentional constraint extension.
- `purchase_return_supplier_credits` is specifically tied to purchase returns. DP supplier receivables must be modeled separately and must not be merged into or corrupt the return-credit lifecycle.
- Existing receipt evidence and accepted/rejected weight validation must remain in place.

## Existing implementation that must remain intact

- Existing PO creation and no-DP workflow.
- Existing receipt inspection and evidence requirements.
- Existing supplier-return credit allocation.
- Existing full settlement path for POs without DP.
- Existing project cash ledger source integrity.
- Existing tenant isolation and server-side authorization model.

## Proposed workflow and state transitions

- PO without DP: unchanged.
- PO with DP: Procurement creates one DP request and supplies PO/condition evidence plus expected arrival date.
- Supplier offset: Procurement records accepted/refused with confirmation date, note, and optional evidence. Only accepted, unused supplier receivable amounts may be allocated to the next PO for the same supplier and tenant.
- Cashier queue: pending DP requests only; Cashier reviews PO details and evidence.
- Cashier payment: require transfer evidence, verify available Project cash, debit Project cash once, mark DP paid, write audit record, notify Procurement/Finance.
- Cashier rejection: require reason; mark DP rejected and linked PO cancelled with an audit record and notification.
- Goods arrival: use the existing receipt workflow. Receipt acceptance still creates the inventory lot and stock movement.
- Final settlement: compute actual accepted-weight cost, subtract DP already paid, then apply eligible same-supplier receivable offsets and existing return credits atomically. Never create a negative payment or silently lose an excess credit.
- Supplier balance: retain source and allocation history; do not silently erase or overwrite receivables.

## Data and security design requirements

- DP request, supplier receivable, allocation, and document metadata tables carry `tenant_id`; use composite tenant foreign keys where supported.
- Private Storage bucket; allowed file types and size limits enforced in both server action and database metadata.
- Cash ledger gains a nullable DP source reference and retains the exactly-one-source check.
- RPCs perform row locking, tenant relationship validation, cash sufficiency checks, single-payment/idempotency protection, and audit writes in one transaction.
- Revoke direct client writes; server actions use the service role only after validating the authenticated actor, tenant, role, permission, project scope, and warehouse scope.
- Add narrowly scoped permission keys only after checking the current permission catalogue; do not grant DP actions by broad role inheritance.
- Reminder delivery must be idempotent (one H-1 and one due-day notification per PO/date); changing the expected date resets the reminder schedule safely.

## Required verification before applying a migration

1. Complete read-only inspection of the current permission catalogue, notification delivery schema, storage policies, and all affected triggers/RPC dependencies.
2. Generate a migration that preserves the no-DP path and the existing supplier-return-credit path.
3. Review the migration and SQL functions for tenant isolation, idempotency, overpayment, rejection, and rollback behavior.
4. Run static checks and targeted tests on a disposable/local database or a verified Staging backup.
5. Only then apply the migration to Staging and deploy the branch Preview for role-by-role testing.
6. Do not touch Production.


## Follow-up security and notification audit (read-only Staging + branch review)

- The current application authorization pattern in `app/dashboard/pembelian/actions.ts` is server-side: `requireAnyRole(["Procurement"])`, active-role check, tenant-bound admin queries, project/warehouse scope checks, and individual permission lookup from `tenant_user_permission_overrides`.
- The established permission keys relevant to this workflow are `transaction.post_recognition` for Procurement-side purchase actions and `payment.post` for Cashier payment actions. The access-policy module treats the existing permission model as fail-closed for sensitive actions. DP actions must not be authorized only by hiding UI controls; server actions must repeat role, permission, tenant, project, and warehouse checks.
- The Owner/Superadmin user-access editor and its database RPC maintain a strict permission-key allow-list. This implementation should reuse the existing purchase/payment permissions rather than silently inventing new keys or bypassing the access editor. If later product requirements demand DP-specific grants, that must be a separate coordinated UI + TypeScript + SQL allow-list change.
- Existing notification delivery is `notifyTenantRoles` in `lib/notifications/delivery.ts`: it resolves active tenant memberships and active role profiles, filters project scope, excludes the actor, uses tenant/recipient/dedupe uniqueness, and sends push notifications best-effort. DP reminders should use the same tenant/role resolution and stable dedupe keys.
- Storage audit: the existing purchase evidence buckets are configured as private buckets (`public=false` in Supabase Storage). No authenticated Storage object policies were returned for `storage.objects`; current application uploads use the server-side admin client. The DP evidence bucket should likewise be private, accessed only through server-side authorization and short-lived signed URLs. Do not make it public.
- Existing receipt/payment document metadata is tenant-scoped and queried with the active tenant. DP document metadata and every Storage path must follow the same pattern, with the tenant ID as the first path segment.
- Notification tables include tenant, recipient, actor, event key, entity reference, target path, metadata, and dedupe key. Existing delivery code is suitable for event-driven DP status notifications; H-1/due-day scheduling still needs a verified scheduler mechanism before implementation. Do not assume a cron job exists.

## Implementation guardrails refined after this audit

1. Reuse `transaction.post_recognition` for Procurement PO/DP/offset-confirmation actions and `payment.post` for Cashier DP payment/rejection actions, in addition to exact active role checks and project/warehouse scope validation.
2. Keep DP evidence private; issue signed URLs only after tenant and role checks.
3. Implement H-1 and due-day reminders only after verifying the repository's actual scheduled-job mechanism. Until then, do not claim automatic reminders are live.
4. Keep supplier receivable ledger and its allocations separate from `purchase_return_supplier_credits`.
5. Extend the existing receipt-completion RPC carefully so DP and supplier offsets are calculated atomically without changing the no-DP behavior.
6. No database migration has been applied and no Storage bucket or transaction has been created by this audit.


## Final checks before drafting the migration

- Confirmed `pg_cron`, `pg_net`, and `pgmq` are not installed in the Staging database.
- The branch's `vercel.json` currently contains only the deployment region (`sin1`); no Vercel Cron schedule is configured. Therefore H-1/due-day reminders are not yet automatic. A protected scheduled endpoint plus Vercel Cron configuration and a `CRON_SECRET` environment variable will be required, or another explicitly approved scheduler.
- The current `project_cash_ledger_source_check` requires exactly one of four sources: `fund_request_id`, `expense_id`, `purchase_payment_request_id`, or `expense_payment_id`. The DP migration must add a fifth source to this exact invariant, add a tenant-composite foreign key and unique idempotency index, and leave the four existing source references intact.
- Existing `purchase_requests`, `purchase_receipts`, `purchase_payment_requests`, and `project_cash_ledger` already carry `tenant_id`; new relations should use composite tenant foreign keys to prevent cross-tenant linkage.
- The Staging audit remains read-only. No SQL has been applied, no cron schedule has been configured, and no bucket has been created or changed.

## Active receipt integration audit (16 Dec 2026)

- The active application path in `recordPurchaseReceipt` calls `complete_purchase_receipt_with_supplier_credit_and_split_with_audit` with the accepted/rejected weight split and optional return-credit ID. The older `complete_purchase_receipt_with_audit` and `complete_purchase_receipt_with_split_with_audit` definitions are not the current caller path.
- The active RPC locks the receipt, validates evidence and PO status, creates inventory lot/movement, applies the optional purchase-return credit, and creates the settlement payment request. Its retrieved definition is not marked `SECURITY DEFINER`; DP integration must preserve this complete behavior and tenant context.
- The Cashier action `payPurchasePayment` calls `pay_purchase_payment_with_audit`; that RPC requires payment evidence, checks Project cash balance, marks the request paid, and inserts the single-source Project cash ledger debit. DP payment needs its own equivalent atomic RPC and ledger source, rather than modifying the receipt settlement payment RPC.
- The existing purchase evidence metadata tables use private buckets, tenant IDs, 10 MB per-file constraints, and server-side upload/register RPCs. DP evidence should follow this established upload/register pattern.
- The UI is currently concentrated in `app/dashboard/pembelian/purchase-manager.tsx`, with server-side data loading in the matching page and actions in `actions.ts`. A DP queue for Cashier must be added without disturbing the existing Procurement receipt workflow.
- The audit confirms that a safe DP migration must update the active receipt-completion RPC (not only the older function), and must separately add DP payment/rejection and Procurement supplier-offset decision actions. No application or database changes have been made during this audit.

## Page/data integration audit (16 Dec 2026)

- `app/dashboard/pembelian/page.tsx` currently loads tenant-scoped PO rows, receipts, payment requests, inventory lots, return credits, and signed evidence URLs. It already applies project scope to PO loading and warehouse scope for Procurement.
- Cashier, Finance, and Management can access the page module, while the UI derives its active mode from the actor's selected role. The DP queue can therefore live on this page, but the server loader must query DP requests tenant-scoped and apply the same project-scope rules.
- The existing Procurement page data contract is `PurchasePageData`; adding DP requires explicit request/document/receivable/allocation data types and signed URLs for private DP evidence. Do not expose Storage object paths as public URLs.
- The current payment cards calculate receipt settlement using gross accepted-weight value, minus the selected Return Supplier credit. The revised detail must separately show DP already paid, accepted supplier receivable offset, Return credit, and final net amount so users can reconcile every component.
- The current page limits PO rows to 300 and loads child data by those PO IDs. DP queue loading for Cashier must not be accidentally limited to only POs visible to Procurement; it should be queried independently within the active tenant and Cashier's allowed project scope.
- No UI files or page loaders have been modified. This was a source review only.

## Settlement arithmetic to preserve auditability

For an accepted receipt:
1. `gross_amount = accepted_weight_kg × PO.price_per_kg`.
2. Apply eligible supplier receivables only when Procurement has recorded supplier agreement; only same-tenant, same-supplier, unallocated remaining balances may be used.
3. Apply the existing Return Supplier credit separately, preserving its current decision and allocation lifecycle.
4. Deduct DP actually paid for this PO.
5. `net_payable = max(gross_amount - eligible_receivable_offset - return_credit_applied - dp_paid, 0)`.
6. If paid DP exceeds the remaining amount due, create a new supplier receivable for the excess; never create a negative payment or silently discard the excess.
7. Persist each applied amount and source allocation in the same database transaction as receipt completion and payment-request creation. Cashier payment remains blocked if any receivable proposed for offset is refused or has not yet been confirmed by Procurement.

## Migration foundation authored (16 Dec 2026)

File: `supabase/migrations/20261216090000_purchase_down_payment_foundation.sql`

GitHub branch only; **not applied** to Supabase Staging or Production.

The first schema-only migration adds:
- Optional expected delivery date on each PO.
- One optional DP request per PO, with review/payment lifecycle and tenant-composite relationships to PO, project, and supplier.
- Private DP evidence metadata with the existing 10 MB PDF/JPEG/PNG constraints.
- A separate supplier receivable balance and allocation history, distinct from Return Supplier credits.
- A new nullable DP source on Project Cash Ledger, preserving the existing four source types and enforcing exactly one source.
- RLS enabled on all four new tables, with no direct client policies; access is intended to remain server-mediated.
- A private Storage bucket for DP payment evidence.

The migration intentionally does not yet:
- Replace the active receipt completion RPC or payment RPC.
- Add DP payment/rejection/supplier-decision RPCs.
- Add app UI/actions, notification delivery, or scheduled reminders.
- Apply itself to any database.

Pre-application review items:
1. Validate generated migration against the exact Staging schema and run it only on Staging after explicit approval.
2. Implement atomic, tenant-validated RPCs for request, Cashier payment/rejection, Procurement supplier decision, receipt settlement, and supplier receivable allocation.
3. Preserve existing no-DP receipt behavior byte-for-byte in outcomes and regression-test inventory/credit/payment flows.
4. Add server actions and role/project/warehouse checks, then DP queue and PO controls.
5. Add reminder scheduler and verify private evidence upload/download before enabling the feature.

## Application RPC integration checkpoint

The current Procurement server action calls the 63-character PostgreSQL function name `complete_purchase_receipt_with_supplier_credit_and_split_with_a` (the Postgres identifier limit truncates the longer historical name). Its current body was retrieved from Staging and reviewed. It atomically completes receipt inspection, inventory lot/movement, optional Return credit allocation, and creates the purchase settlement request.

The existing Cashier settlement action calls `pay_purchase_payment_with_audit`. DP must have its own payment RPC and ledger source; it must not reuse the receipt-payment RPC because DP occurs before receipt.

The next code change must be a separate RPC migration that:
- Creates DP request with PO/project/supplier consistency checks.
- Rejects a DP request and cancels the linked PO atomically, only while the PO has no receipt and DP is unpaid.
- Pays DP only after Cashier permission and evidence metadata exist, checks active project and cash balance, and writes exactly one DP cash-ledger debit plus audit log in one transaction.
- Records supplier offset acceptance/refusal through Procurement; refused and pending balances are excluded from settlement.
- Replaces the active receipt RPC with an audited DP-aware variant: calculate accepted-weight gross amount, apply existing Return credit and agreed receivable allocations, deduct DP paid, create a receivable for any DP excess, and leave no-DP receipts with the existing outcome.
- Locks rows in a stable order and uses tenant-scoped predicates to avoid double payment or concurrent double allocation.

No RPC or app code was changed in this checkpoint. The schema foundation migration remains review-only and unapplied.


## Transaction RPC checkpoint (16 Dec 2026)

A second migration has now been authored on the feature branch only:

`supabase/migrations/20261216120000_purchase_down_payment_transaction_rpcs.sql`

It currently defines five transactional functions:
- `create_purchase_down_payment_request_with_audit`: creates one pending DP request for an open PO that has no receipt.
- `approve_purchase_down_payment_with_audit`: records Cashier approval after rechecking that the PO remains open and has no receipt.
- `reject_purchase_down_payment_with_audit`: rejects the pending DP and cancels its PO atomically, only before receipt.
- `pay_purchase_down_payment_with_audit`: requires private evidence metadata, checks project availability and cash balance, records one DP ledger debit, and marks the DP paid atomically.
- `set_supplier_receivable_decision_with_audit`: records Procurement's explicit acceptance/refusal of a supplier receivable offset.

Execution grants are restricted to `service_role`; browser roles are revoked. The application must still enforce active tenant, active role, permission key, and project/warehouse scope before calling these RPCs.

Important limitations still open:
1. The active receipt-completion RPC has **not** yet been replaced with the DP-aware settlement implementation. This is the next high-risk SQL change.
2. Supplier receivable creation/allocation is not yet wired into receipt completion; no claim of complete settlement behavior is made.
3. The DP request upper-bound rule against PO value still needs a business-rule confirmation and implementation.
4. App actions, upload/register evidence flow, page data, Cashier queue, Procurement supplier decision UI, notifications, and scheduled reminders are not implemented.
5. The migration has not been applied or executed against Staging. SQL static validation and disposable-database tests are still required.

The active receipt RPC and current Cashier payment RPC were re-read from Staging in read-only mode. Existing payment RPC calculates available Project cash as the sum of ledger amounts and writes a negative debit. The DP payment RPC follows that ledger convention and explicitly supplies `tenant_id`.

**Safety status:** both DP migrations are GitHub branch artifacts only. No Staging SQL, Storage bucket, transaction, Preview deployment, or Production resource has been changed.


## Tenant guard refinement (16 Dec 2026)

A further read-only inspection of the existing `enforce_tenant_row_isolation()` trigger showed that it validates the actor's active tenant membership and cross-tenant parent relationships. The schema foundation migration now attaches this existing guard to all four new DP/receivable tables. Supplier receivables and allocation rows also carry `updated_at/updated_by` fields so updates can be actor-tracked by the existing trigger convention.

The DP RPC migration sets explicit tenant IDs on cash-ledger and audit rows, and its execute grants are limited to `service_role`. Server actions remain responsible for the role/permission/scope authorization checks before invoking these RPCs.


## DP-aware receipt settlement checkpoint (16 Dec 2026)

A third branch-only migration has been authored:

`supabase/migrations/20261216140000_purchase_down_payment_receipt_settlement.sql`

It replaces the exact active receipt RPC used by the current application and adds a guard to the existing Cashier receipt-payment RPC.

The new receipt transaction preserves the current checks and operations:
- Requires weight and value evidence.
- Validates accepted + rejected weight against actual receipt weight.
- Requires a rejection reason when any weight is rejected.
- Preserves the existing Return Supplier credit selection, eligibility, allocation, balance update, and audit event.
- Preserves PO completion, inventory lot creation, inventory movement, and payment request creation.

Additional DP settlement behavior:
- If a PO has a DP request, it must be fully paid before an accepted receipt can complete.
- The paid DP is deducted from accepted-weight gross amount after existing Return Supplier credit.
- Older supplier receivables are allocated only when they are explicitly `Disetujui`, belong to the same tenant and supplier, and have remaining balance. Allocation is limited to the cash amount still payable, so a prior receivable is not consumed beyond the current settlement.
- Allocation rows and supplier balance updates are written in the same transaction as receipt completion.
- If DP paid exceeds accepted goods value after Return Supplier credit, the excess becomes a new `Menunggu Konfirmasi Supplier` receivable linked to that DP and receipt.
- A paid DP is moved to `Selesai` when an accepted receipt closes its PO.
- The resulting payment request is never negative. A zero amount is marked settled; a positive amount remains awaiting Cashier payment.
- Existing Cashier payment RPC now blocks payment while that supplier has any outstanding receivable in `Menunggu Konfirmasi Supplier` or `Ditolak`, requiring Procurement to record the supplier's offset decision first.

The migration also extends the strict `audit_logs` action/entity allow-lists for DP and receivable events. The foundation migration adds `updated_by` to DP requests so the existing tenant-isolation trigger can validate the actor on lifecycle updates.

## Important business and test boundaries

- For partial or fully rejected receipts, the existing behavior is preserved: no lot/payment is created and the PO remains open. A paid DP remains linked to the open PO until an accepted receipt is completed.
- The supplier receivable allocation algorithm applies existing agreed receivables only against the remaining cash due after DP and Return Supplier credit. It does not consume an old receivable when DP/Return credit already covers the receipt.
- The current RPC changes have not yet been applied or run against a database. A PostgreSQL syntax/dependency review and test execution are still mandatory.
- App server actions and UI are not yet integrated. In particular, DP evidence upload/register, notification delivery, and supplier decision controls remain outstanding.
- Automatic H-1/due-day reminders remain outstanding pending a protected scheduler implementation and configuration.

**Safety status:** all three migrations are branch artifacts only. No SQL has been applied to Staging or Production; no Preview deployment has been triggered.


## Application and scheduled reminder integration checkpoint (16 Dec 2026)

The feature branch now includes first-pass application integration:

- `app/dashboard/pembelian/actions.ts`: Procurement DP request + support upload, Cashier approve/reject + payment proof upload + payment, and Procurement supplier-offset decision actions. Each action checks active role, established permission key, tenant-bound row lookup, and project/warehouse scope where relevant.
- `app/dashboard/pembelian/page.tsx`: loads tenant/project/warehouse-scoped DP queue independently of the 300-row PO list, private signed evidence URLs, supplier receivables, and active allocation rows.
- `app/dashboard/pembelian/purchase-manager.tsx`: optional DP request form on an open PO, Cashier DP queue, supplier receivable decision list, overdue state, and detailed DP/receivable settlement breakdown.
- `purchase_down_payment_documents.document_type` distinguishes `request_support` from `payment_proof`. Cashier approval requires at least one request-support document; DP payment requires at least one payment-proof document.
- DP amount is capped at estimated PO value (estimated weight × price per kg), enforced in both server action and RPC.
- Failed multi-file uploads clean up files and metadata created during that upload attempt. Procurement can retry adding support documents while the DP request remains pending.

Scheduled arrival reminders:
- `app/api/cron/purchase-delivery-reminders/route.ts` is protected by `Authorization: Bearer $CRON_SECRET`.
- It computes business date in Asia/Jakarta, sends H-1 and due-day notifications to Procurement/Management, and uses date-specific event keys for deduplication.
- `vercel.json` schedules the endpoint daily at 08:00 WIB (01:00 UTC).
- The existing notification delivery helper now permits a null actor for system-generated reminders; the notifications schema allows nullable `actor_user_id`.
- The overdue state is derived from expected delivery date while the PO remains `Menunggu Barang`.

Operational limitations:
1. Vercel Cron executes on Production deployments, not ordinary Preview deployments. A Preview endpoint can be tested manually, but automatic reminders require the Production cron schedule and a configured `CRON_SECRET`.
2. `CRON_SECRET` has **not** been created or configured in Vercel. No environment variable was changed.
3. The new DP tables and RPC migrations remain unapplied. Therefore the application Preview may build but will not be fully functional against Staging until the reviewed migrations are applied there.
4. No Production deployment, Staging migration execution, or live DP transaction has been performed.


## Receipt cancellation reconciliation

A read-only review of the existing `cancel_received_purchase_with_audit` flow found that it reverses Return Supplier credit allocations but did not know about DP or the new supplier receivable allocations. The third migration now:
- Blocks cancellation of an accepted receipt when its PO has a paid DP; a dedicated DP refund/reversal workflow is required instead of silently leaving the DP cash debit behind.
- Reverses any supplier receivable allocations applied to the receipt, restores the receivable's remaining balance/status, marks each allocation reversed, and writes an audit event.
- Preserves existing Return Supplier credit restoration and inventory/PO/payment cancellation behavior for eligible no-DP receipts.

The matching Procurement server action and UI also block/hide receipt cancellation when DP has been paid. This is a deliberate safety restriction until a proper supplier DP refund workflow exists.


## Supabase Staging migration application and verification (16 Dec 2026)

The three reviewed DP migrations were successfully applied to Supabase project `fupysobjbzggxidrgfcu` (Belanja_Staging), in this order:

1. `purchase_down_payment_foundation`
2. `purchase_down_payment_transaction_rpcs`
3. `purchase_down_payment_receipt_settlement`

Before applying, all three files were executed together inside one transaction ending in `ROLLBACK`; PostgreSQL accepted the complete DDL/function definitions and no dry-run changes persisted.

Post-apply read-only verification:
- Four DP tables exist.
- `purchase_requests.expected_delivery_date` exists.
- `project_cash_ledger.purchase_down_payment_id` exists.
- Seven relevant RPC functions exist, including the active receipt and payment RPC replacements.
- Four new tables have RLS enabled and tenant-row guard triggers.
- The evidence bucket exists and is private.
- The seven transactional RPCs are executable by `service_role` only; `anon` and `authenticated` cannot execute them.
- Migration history contains all three named migrations.
- No DP transaction/test data has been inserted.

Supabase Security Advisor reports INFO-level `rls_enabled_no_policy` findings for the four new tables. This is intentional for the current server-mediated access design: RLS is enabled with no browser-role policies, and the application reads/writes through authenticated server actions using service role. Do not add broad client policies.

Additional correctness safeguards:
- Paid DP cannot be paid again, and the DP payment RPC now rechecks PO status and absence of a receipt while locking the PO.
- A fully rejected receipt turns the entire paid DP into a supplier receivable awaiting supplier offset decision.
- Receipt cancellation is blocked in the server action/UI when paid DP or an active supplier-receivable offset exists, because a dedicated refund/allocation reversal workflow is not yet available. This avoids orphaning a real cash outflow or offset.
- No real DP request, transfer, receipt, supplier decision, or cash ledger transaction has been tested yet.

## DP Preview environment configuration

Two branch-specific Preview variables were created for `feature/purchase-down-payment-staging-20261216`:
- `NEXT_PUBLIC_SUPABASE_URL` copied from the verified Staging Preview branch and points to project `fupysobjbzggxidrgfcu`.
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` copied from the same verified Staging Preview branch.

The existing branch-specific `SUPABASE_SECRET_KEY` is a Vercel Sensitive variable and its value is not readable through the integration, so it has not been copied. The DP Preview therefore still needs the Staging secret key configured directly in Vercel (or a newly generated Staging secret key) before server-side admin actions and data loading can be tested. Do not use a Production secret key here.

No Production Vercel variables or Production deployment were changed. The H-1/due-day cron is not active on Preview; it also needs a configured `CRON_SECRET` and a later, separately approved Production deployment before automatic scheduling can be activated.
