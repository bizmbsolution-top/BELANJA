# BELANJA Down Payment (DP) — Staging Implementation

Status: design baseline; not applied to Supabase.  
Target branch: `feature/purchase-down-payment-staging-20261216`  
Target database: `Belanja_Staging` (`fupysobjbzggxidrgfcu`)  
Production changes: prohibited during this work.

## Confirmed business requirements

1. DP is optional on a Purchase Order (PO). A PO without DP continues through the existing receipt and full-payment flow.
2. A DP request is linked to exactly one PO and appears in the Cashier queue.
3. Cashier opens the PO breakdown and supporting photos, verifies the request, and either pays the DP or rejects it.
4. Rejecting the DP also rejects/cancels the linked PO; it must not remain in the normal goods-arrival queue.
5. Transfer payment evidence is required and must be stored privately with tenant-scoped metadata.
6. The PO carries an expected warehouse-arrival date. The workflow needs H-1 and due-day reminders and an overdue state.
7. Accepted goods still go through the existing receipt evidence, accepted/rejected weight, lot, and stock workflow.
8. Final payable amount must account for the DP already paid and any eligible supplier receivable/credit. Supplier receivables must be deducted from the next payment to that same supplier. Cashier payment is blocked if the supplier refuses that offset.
9. All actions must be tenant-scoped, role/permission checked, audited, and tested in Staging before Production is considered.

## Existing implementation that must remain intact

- Existing PO creation and no-DP workflow.
- Existing receipt inspection and evidence requirements.
- Existing supplier-return credit allocation.
- Existing full settlement path for POs without DP.
- Existing project cash ledger and its single-source constraint, extended carefully if DP is added as a new source.
- Existing tenant isolation trigger and server-side authorization model.

## Proposed workflow and state transitions

- PO without DP: unchanged.
- PO with DP: Procurement creates a DP request and provides PO/condition evidence plus expected arrival date.
- Cashier queue: pending DP requests only; Cashier reviews PO details and evidence.
- Cashier payment: require transfer evidence, verify available Project cash, debit Project cash once, mark DP paid, write audit record, notify Procurement/Finance.
- Cashier rejection: require reason; mark DP rejected and linked PO cancelled with an audit record and notification.
- Goods arrival: use the existing receipt workflow. Receipt acceptance still creates the inventory lot and stock movement.
- Final settlement: compute actual accepted-weight cost, subtract DP already paid, and apply eligible same-supplier receivables/credits atomically. Never create a negative payment.
- Supplier balance: retain a traceable source and allocation history; do not silently erase or overwrite receivables.

## Data and security design requirements

- DP request and document tables carry `tenant_id`; use composite tenant foreign keys where supported.
- Private Storage bucket; allowed file types and size limits enforced in both server action and database metadata.
- Cash ledger gains a nullable DP source reference and retains the exactly-one-source check.
- RPCs perform row locking, tenant relationship validation, cash sufficiency checks, single-payment/idempotency protection, and audit writes in one transaction.
- Revoke direct client writes; server actions use the service role only after validating the authenticated actor, tenant, role, permission, project scope, and warehouse scope.
- Add narrowly scoped permission keys only after checking the current permission catalogue; do not grant DP actions by broad role inheritance.
- Reminder delivery must be idempotent (one H-1 and one due-day notification per PO/date); changing the expected date resets the reminder schedule safely.

## Required verification before applying a migration

1. Confirm the live Staging definitions of the receipt-completion RPC, cash ledger constraints/triggers, audit constraints, permission catalogue, and notification delivery schema.
2. Generate a migration that preserves the no-DP path and the existing supplier-return-credit path.
3. Review the migration and SQL functions for tenant isolation, idempotency, overpayment, rejection, and rollback behavior.
4. Run static checks and targeted tests on a disposable/local database or a verified Staging backup.
5. Only then apply the migration to Staging and deploy the branch Preview for role-by-role testing.
6. Do not touch Production.

## Decision still needed before supplier-offset UI is finalized

The business rule is confirmed: supplier receivables are deducted from the next payment, and Cashier must not pay if the supplier refuses the offset. The application still needs an explicit, auditable way to record supplier acceptance/refusal (for example, who records the supplier's confirmation and what evidence is required). Do not infer or auto-mark supplier acceptance.
