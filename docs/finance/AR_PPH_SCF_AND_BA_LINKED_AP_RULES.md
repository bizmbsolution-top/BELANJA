# AR Business Rules — Mandatory PPh, SCF AP Cost, and BA-linked Expenses

Status: approved business-rule alignment; documentation only. No application code, database schema, or production data changed.

## Existing implementation verified

### Sales invoice deductions
- The Owner master page is `app/dashboard/potongan-invoice`.
- It stores components in `sales_invoice_deduction_components`, scoped by tenant and optionally customer.
- Production currently has active PPH/PPh components at 2% and SCF PT TIMAH at 0.5%, including generic and customer-specific entries.
- `app/dashboard/penerimaan-penjualan/manager.tsx` currently lets Finance choose any applicable deduction component. Both PPH and SCF are optional in the legacy UI.
- The current UI calculates percentage deductions from gross `sales_orders.final_amount`.
- `record_sales_order_settlement` stores gross amount, total deductions, and net amount. The Finance cash trigger posts only the net settlement amount.
- The current settlement model permits only one settlement per sales order, so it is not a multi-receipt AR ledger.
- The current production AP page loads only active categories with `expense_type = company_payable`; AP already supports linking its header to one completed BA through `expenses.sales_order_id`.

### AP and BA linkage
- AP create/update actions pass `sales_order_id` to `ap_create_draft_with_audit` / `ap_update_draft_with_audit`.
- AP form allows Finance to select one completed BA belonging to the selected Project.
- AP validation and database logic reject `transaction_deduction` categories as company AP.
- Production expense categories include:
  - `Royalti Fee Kemitraan` — `company_payable`
  - `Biaya Keamanan` — `company_payable`
  - `Fee Keamanan` — `company_payable`
- SCF being present in the invoice deduction master does not mean an SCF company-payable AP category is already configured. A read-only production query found no SCF-named row in `expense_categories`. The MBS tenant has active `Royalti Fee Kemitraan` and `Biaya Keamanan` company-payable categories, but no SCF category. Add/configure the SCF company-payable category as a separate, explicitly authorized category-master change before AP users need it.
- AP's BA reference is at document/header level. One AP document can be linked to one BA; line items inherit that document relationship for BA reporting.

## Approved business rules

### 1. PPh — mandatory sales deduction
At BA finalization, calculate and snapshot PPh according to the applicable active customer/tenant rule.

`Gross BA` = final accepted weight × final selling price.

`PPh` = gross BA × configured applicable PPh rate, using the configured calculation basis and defined currency rounding.

`Initial AR` = Gross BA − PPh.

Implementation requirements:
- Use the applicable master configuration; do not hardcode the currently observed 2% rate.
- Prefer one active customer-specific rule over the tenant-generic rule.
- If no applicable PPh rule or more than one equally applicable rule exists, block BA finalization and show a clear configuration error. Never silently omit PPh.
- Snapshot rule/component ID, rate, basis, gross base, calculated amount, and actor/time on the BA/AR record.
- Finance cannot remove PPh with an optional checkbox. Any exemption or correction must be an explicit, audited Owner-authorized exception.
- PPh is a non-cash statutory deduction. It reduces initial AR but does not create a Finance cash credit.

### 2. SCF — optional company expense/AP
SCF is removed from sales invoice deductions and the new AR calculation.

When the SCF bank facility is actually used:
- record the actual SCF charge as a company expense/AP using an active `company_payable` expense category;
- require supporting invoice/bank evidence and the actual amount;
- link the AP document to the relevant BA using the existing header-level `sales_order_id` reference where applicable;
- include it as a BA-linked operating cost for cost/margin reporting;
- do not subtract it from buyer AR and do not create a buyer-side SCF offset.

When SCF is not used, no SCF AP document is required. Do not create a default or automatic SCF expense.

The SCF company-payable category must be verified in the tenant's expense category master. If missing, its creation/configuration is a separate category-master change and must not be silently assumed or applied to production.

### 3. Royalty and security — company AP, not sales invoice deductions
Royalty, security, partner fees, and similar costs remain company-payable expenses/AP:
- they do not reduce initial AR;
- they do not reduce buyer payment due;
- they do not create a buyer-side invoice deduction;
- Finance may link the AP document to the relevant BA using the existing AP `sales_order_id` reference;
- paid/unpaid status remains governed by AP/payment records;
- BA cost reporting may include linked AP costs separately from AR and cash collection.

## New AR formula

At BA finalization:

`Initial AR = Gross BA − Mandatory PPh`

After BA:

`Outstanding AR = Initial AR − Posted buyer cash receipts − Other explicitly approved buyer-side offsets`

SCF, royalty, security, and other company AP expenses are excluded from this formula. Only posted buyer cash receipts create Finance cash credits. PPh is the mandatory non-cash deduction used to establish initial AR.

## Legacy transition

- Preserve historical settlement and deduction rows as recorded.
- Do not automatically convert historical SCF deductions to AP or backfill old settlements as new AR receipts.
- Reconcile historical transactions individually with supporting evidence before any correction.
- Keep the legacy settlement Finance trigger unchanged during AR implementation; new receipt records must use a separate source type and idempotency key.

No application code, migration, or production data was changed by this documentation update.
