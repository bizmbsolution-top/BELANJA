# Tax master code reconciliation — confirmed business rules

Date: 2026-12-30  
Reference branch inspected: `migration/restore-tax-master-reconcile-20261223`  
Database inspection: Restore `lcuvdxrcjpzkveiinsal` (read-only), Production `zguzjoqmghmmviyixecz` (read-only).

## Confirmed canonical tax codes

The user confirmed the final BELANJA tax-code list on 2026-12-30:

1. PPN
2. PPH21
3. PPH23
4. PPH4(2)
5. PPNBM
6. BM — Bea Masuk

The candidate app code currently exposes a different six-code list in:
- `app/dashboard/potongan-invoice/manager.tsx`
- `app/dashboard/potongan-invoice/actions.ts`
- `app/dashboard/potongan-invoice/page.tsx`
- `app/dashboard/pembelian/page.tsx`

Candidate list:
1. PPN
2. PPNBM
3. PPH22
4. PPH23
5. PPH4(2)
6. METERAI

Candidate code must be reconciled: replace PPH22 with PPH21 and METERAI with BM (Bea Masuk). Do not treat BM as Bea Meterai. Keep the canonical list consistent across master UI, AR/AP selectors, validation, snapshots, and migration/RPC logic.

## Confirmed selection behavior

The user confirmed:
- No tax is automatically selected or applied as a default.
- Tax selection is optional for each transaction; the user explicitly chooses the applicable tax component(s) when creating/finalizing the transaction.
- This applies to all six codes, including PPNBM and BM (Bea Masuk). Neither PPNBM nor BM may be auto-applied.
- The UI must allow the user to choose the relevant tax for the transaction rather than silently assuming a tax applies.
- If no tax is selected, the transaction proceeds without tax additions or deductions.

Implementation implication: do not enforce mandatory PPh on AR finalization. Preserve explicit user selection and persist transaction-time tax snapshots so later master edits do not rewrite historical transactions. The tax component's configured AR/AP applicability and treatment should determine where it is offered and how it is calculated; do not infer that every tax applies to every transaction type merely because it is in the canonical master list.

## Restore data observed

The current Restore table contains five rows total across tenants:
- tenant `1cfaab50-621d-48bc-8425-1b3a41cba6f1`: generic PPH (AR withholding), PPN (AR/AP add), PPH23 (AR/AP withholding).
- two other tenants each have a customer-specific legacy PPH row (AR withholding).

No PPH21, PPH22, PPH4(2), PPNBM, BM, or METERAI rows were present in the inspected table. This is a finding about current stored data, not proof that those codes were never tested in the UI.

Restore schema permits broad `tax_type` values `PPN`, `PPH`, `OTHER`; it does not encode the six business codes as six separate tax types. The six code identity is stored in `code`, while AR/AP direction and treatment are stored separately.

## RPC and behavior findings

The Restore tax RPC migration:
- permits zero selected tax components at BA finalization;
- validates selected AR components against customer-tax assignments;
- calculates additions and withholding from selected component snapshots;
- stores tax lines and computes initial AR as gross + additions - deductions;
- stores AP tax additions/withholding and net paid amount when paying a purchase payment.

The current RPC permits zero selections, which matches the confirmed optional/no-default rule. It still needs code reconciliation and verification that PPH21 and BM (Bea Masuk) are correctly classified and that PPNBM/BM can be explicitly selected where their AR/AP applicability is configured.

## Remaining implementation checks

1. Reconcile all candidate code constants, labels, validation, and tax snapshots to the six canonical codes.
2. Verify AR/AP applicability and treatment configuration is respected by selectors for all six codes, including PPNBM and BM; no component is preselected.
3. Verify zero-tax transactions, single-tax selection, and multiple-tax selection calculate correctly and retain immutable transaction snapshots.
4. Verify PPh legacy snapshot fields correctly recognize PPH21, PPH23, and PPH4(2) according to configured treatment rather than relying on an overly broad or incorrect code assumption.

## Safety

The canonical six tax codes and no-default/optional-selection behavior are confirmed. No application code or database was changed in this documentation update. No Restore or Production writes were made. No migration or deployment was run. Do not deploy the candidate tax implementation to Production until code and RPC reconciliation is completed and verified.

## Implementation progress — 2026-12-30

Application code on `chore/production-db-reconciliation-plan-20261230` has been aligned to the confirmed six-code list:

- `app/dashboard/potongan-invoice/manager.tsx`: canonical list and labels; BM is Bea Masuk; percentage entry for all six codes.
- `app/dashboard/potongan-invoice/actions.ts`: server validation and stored classification updated; PPH21 is PPH/withholding, BM is OTHER/add.
- `app/dashboard/potongan-invoice/page.tsx` and `app/dashboard/pembelian/page.tsx`: only canonical codes are offered from the master.
- `app/dashboard/penjualan/sales-manager.tsx` and `app/dashboard/penjualan/actions.ts`: customer AR selection and server-side classification updated for PPH21 and BM.
- `app/dashboard/pelanggan/page.tsx`: customer AR tax configuration now exposes the canonical six codes.

Selection behavior remains optional and manual:
- AR transaction checkboxes start unchecked.
- Customer AR tax configuration starts with no selected components for a new customer and remains a separate availability setting.
- AP purchase request starts with tax disabled and an empty selection; choosing “Ya, dikenakan” still requires manual selection.
- Multiple tax components remain supported.
- The tax RPC uses the broad `tax_type='PPH'` classification for PPh snapshot compatibility; PPH21, PPH23, and PPH4(2) all use this classification.

## Data migration caution

Restore still has a generic legacy `PPH` row in the inspected tenant and two customer-specific generic `PPH` rows in other tenants. These are not renamed to PPH21: their precise legal tax identity cannot be inferred. The canonical-code filters prevent generic legacy `PPH` from appearing as one of the six selectable codes. Historical transaction snapshots are not rewritten.

Production's legacy `sales_invoice_deduction_components` table does not yet have the newer columns (`tax_type`, `tax_direction`, `applies_to`, `ar_tax_treatment`, `ap_tax_treatment`). The newer-column data query therefore cannot run against Production until the reviewed schema migration is staged. This was a read-only schema mismatch, not a data change.

## Verification status

- Code edits are committed on the reconciliation branch.
- Vercel preview deployment for commit `061a5c07e4ce3fbcefecd1bd05f233568e01712d` was observed in BUILDING state; compile/runtime verification is still pending.
- No Restore or Production database writes were made.
- No Supabase migration was executed.
- No Production deployment or promotion was performed.
