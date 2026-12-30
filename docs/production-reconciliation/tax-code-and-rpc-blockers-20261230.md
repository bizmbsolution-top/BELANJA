# Tax master code reconciliation — blocker before Production migration

Date: 2026-12-30  
Reference branch inspected: `migration/restore-tax-master-reconcile-20261223`  
Database inspection: Restore `lcuvdxrcjpzkveiinsal` (read-only), Production `zguzjoqmghmmviyixecz` (read-only).

## Confirmed mismatch

The candidate app code currently exposes these six codes in:
- `app/dashboard/potongan-invoice/manager.tsx`
- `app/dashboard/potongan-invoice/actions.ts`
- `app/dashboard/potongan-invoice/page.tsx`
- `app/dashboard/pembelian/page.tsx`

Current candidate list:
1. PPN
2. PPNBM
3. PPH22
4. PPH23
5. PPH4(2)
6. METERAI

The previously approved BELANJA business vocabulary in the project decision history is:
1. PPN
2. PPH21
3. PPH23
4. PPH4(2)
5. PPNBM
6. BM

Therefore two codes differ: candidate uses PPH22 instead of PPH21, and METERAI instead of BM. BM is ambiguous unless its full meaning is confirmed (for example, Bea Masuk vs Bea Meterai). These are not safe to silently substitute because they have different business meanings and can change AR/AP treatment.

## Restore data observed

The current Restore table contains five rows total across tenants:
- tenant `1cfaab50-621d-48bc-8425-1b3a41cba6f1`: generic PPH (AR withholding), PPN (AR/AP add), PPH23 (AR/AP withholding).
- two other tenants each have a customer-specific legacy PPH row (AR withholding).

No PPH21, PPH22, PPH4(2), PPNBM, BM, or METERAI rows were present in the inspected table. This is a finding about current stored data, not proof that those codes were never tested in the UI.

Restore schema permits broad `tax_type` values `PPN`, `PPH`, `OTHER`; it does not encode the six business codes as six separate tax types. The six code identity is stored in `code`, while AR/AP direction and treatment are stored separately.

## RPC and behavior findings

The Restore tax RPC migration:
- permits optional tax selection in its schema comments and does not require any tax selection at BA finalization;
- validates selected AR components against customer-tax assignments;
- calculates additions and withholding from the selected component snapshots;
- stores tax lines and computes initial AR as gross + additions - deductions;
- stores AP tax additions/withholding and net paid amount when paying a purchase payment.

The RPC counts selected withholding components with `tax_type='PPH'` for the legacy PPh snapshot fields. If the final business model requires a mandatory PPh component, the current RPC logic does not enforce that requirement (it allows zero selected tax components). This must be resolved against the latest approved business rule before migration.

## Required decisions before code/schema changes

1. Confirm the exact six canonical codes and the intended full meaning of `BM`.
2. Confirm whether PPh is optional per transaction (as the current tax selection flow says) or mandatory for AR finalization (as a separate legacy business-rule document says).
3. Confirm whether PPNBM and BM should both be applicable to AR and AP, or have distinct applicability/treatments. The current generic UI applies one selected treatment to both AR and AP; that may be too coarse if the intended tax treatment differs by side.

## Safety

No application code or database was changed in this inspection. No Restore or Production writes were made. No migration or deployment was run. Do not deploy the candidate tax implementation to Production until these decisions are reconciled and the RPC behavior is verified.
