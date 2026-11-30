# AR Business Rules — PPh, SCF, and BA-linked AP

Status: codebase audit and proposed AR rule alignment. Documentation only; no application code or database changes.

## Existing implementation verified

### Sales invoice deductions
- The Owner master page is `app/dashboard/potongan-invoice`.
- It stores components in `sales_invoice_deduction_components`, scoped by tenant and optionally customer.
- Production currently has active PPH/PPh components at 2% and SCF PT TIMAH at 0.5%, including generic and customer-specific entries.
- `app/dashboard/penerimaan-penjualan/manager.tsx` currently lets Finance choose any applicable deduction component. Both PPH and SCF are optional in the UI.
- The current UI calculates percentage deductions from gross `sales_orders.final_amount`.
- `record_sales_order_settlement` stores gross amount, total deductions, and net amount. The Finance cash trigger posts only the net settlement amount.
- The current settlement model permits only one settlement per sales order, so it is not a multi-receipt AR ledger.

### AP and BA linkage
- AP header has nullable `expenses.sales_order_id`.
- AP create/update actions pass `sales_order_id` to `ap_create_draft_with_audit` / `ap_update_draft_with_audit`.
- AP form allows Finance to select one completed BA belonging to the selected Project.
- AP validation and database logic reject `transaction_deduction` categories as company AP.
- Production expense categories include:
  - `Royalti Fee Kemitraan` — `company_payable`
  - `Biaya Keamanan` — `company_payable`
  - `Fee Keamanan` — `company_payable`
- AP's BA reference is at document/header level. One AP document can be linked to one BA; line items inherit that document relationship for BA reporting.
- BA cost detail reporting combines linked AP v2 documents and legacy BA expense items. This supports cost traceability without reducing the buyer's AR.

## Agreed interpretation for AR design

### 1. PPh — mandatory sales deduction
At BA finalization, calculate and snapshot PPh according to the applicable customer/company rule. PPh is mandatory and reduces the initial receivable.

`Gross BA` = final accepted weight × final selling price.

`PPh` = mandatory PPh calculated on the configured applicable basis/rate.

`Initial AR` = Gross BA − PPh.

The PPh rate must come from the applicable master/rule and be snapshotted on the BA/AR record. Finance must not be able to omit PPh for a BA where the rule requires it. Any exceptional exemption or correction must be an explicit, audited exception—not a silent omission.

### 2. SCF — conditional sales deduction
SCF is not included automatically. It is applied only when the specific BA/customer settlement actually uses the SCF bank facility and the SCF amount appears in the supporting invoice/bank breakdown.

When SCF is used:
- record the actual SCF amount and evidence as a separate conditional sales deduction;
- reduce the receivable by that amount only when the SCF deduction is confirmed/posted;
- do not create a Finance cash credit for SCF;
- record only the actual net money received as Finance cash credit.

When SCF is not used, SCF amount is zero and it does not affect AR.

Important distinction to confirm in implementation: if a bank charges SCF separately to the company rather than withholding it from the buyer's settlement, that bank charge must be recorded as a company expense/AP, not as a reduction of buyer AR. The current legacy screen models SCF as an invoice deduction from the buyer's net settlement; the new AR flow should preserve that treatment only when supported by the actual settlement breakdown.

### 3. Royalty and security — company AP, not sales invoice deductions
Royalty, security, partner fees, and similar costs remain company-payable expenses/AP:
- they do not reduce initial AR;
- they do not reduce buyer payment due;
- they do not create a buyer-side invoice deduction;
- Finance may link the AP document to the relevant BA using the existing AP `sales_order_id` reference;
- paid/unpaid status remains governed by AP/payment records;
- BA profitability/cost reporting may include linked AP costs separately from AR and cash collection.

## Formula for the new AR model

At BA finalization:

`Initial AR = Gross BA − Mandatory PPh`

After BA:
`Outstanding AR = Initial AR − Confirmed SCF deduction (if applicable) − Posted buyer cash receipts − Other explicitly approved buyer-side invoice offsets`

Only posted cash receipts create Finance cash credits. PPh and confirmed buyer-side SCF are non-cash deductions/settlement components. AP costs such as royalty/security remain outside the AR formula.

Do not migrate old settlements into new AR receipts without transaction-by-transaction reconciliation. Legacy settlement rows combine gross BA, optional deductions, and a single net receipt, and do not support partial receipt history.

No code, migration, or production data was changed by this audit.
