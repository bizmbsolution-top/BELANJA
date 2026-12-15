-- Fix Expense rejection audit allow-list and tenant-scoped cancellation audit.
ALTER TABLE public.audit_logs DROP CONSTRAINT IF EXISTS audit_logs_action_check;
ALTER TABLE public.audit_logs ADD CONSTRAINT audit_logs_action_check CHECK (action = ANY (ARRAY[
'user.created','user.access_updated','user.email_update_requested','user.email_updated','user.email_update_failed','user.password_reset_requested','user.password_reset','user.password_reset_failed',
'supplier.created','supplier.updated','purchase_category.created','purchase_category.updated','warehouse.created','warehouse.updated','warehouse.projects_updated',
'expense_category.created','expense_category.updated','uom.created','uom.updated','expense.created','expense.updated','expense.submitted','expense.paid','expense.cancelled','expense.rejected',
'expense_document.uploaded','expense_document.deleted','expense.payment_evidence_uploaded','project.created','project.updated','fund_request.created','fund_request.executed','fund_request.corrected','fund_request_document.uploaded','fund_request.rejected','fund_request.cancelled',
'purchase_request.created','purchase_request.cancelled','purchase_receipt.created','purchase_receipt.updated','purchase_receipt.accepted','purchase_receipt.rejected','purchase_receipt.cancelled','purchase_receipt.inspected','purchase_payment.requested','purchase_payment.paid','purchase_payment.cancelled','purchase_payment.rejected','purchase_receipt_document.uploaded','purchase_payment_document.uploaded',
'lot.created','lot.marked_problematic','lot.restored_normal','lot.cancelled','lot.returned','lot.quarantined','customer.created','customer.updated','sales_draft.created','sales.dispatched','sales.finalized','sales.ba_document_uploaded',
'sales_expense_master.created','sales_expense_master.updated','sales.expenses_generated','expense.sales_ba_draft_created','expense.sales_ba_submitted','sales_expense_period.closed','sales.settlement_received','sales.invoice_deduction_created','sales.invoice_deduction_updated',
'purchase_return.draft_created','purchase_return.posted','purchase_return.cancelled','purchase_return.credit_decision_set','purchase_receipt.credit_applied','purchase_receipt.credit_reversed','expense.ap_payment_posted','finance.opening_balance.set'
]::text[]));

DROP FUNCTION IF EXISTS public.cancel_expense_with_audit(uuid, uuid, text);
CREATE OR REPLACE FUNCTION public.cancel_expense_with_audit(
  p_expense_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_reason text
) RETURNS void
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_before public.expenses%rowtype;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 OR length(btrim(p_reason)) > 500 THEN
    RAISE EXCEPTION 'Cancellation reason must contain 1 to 500 characters';
  END IF;
  SELECT * INTO v_before FROM public.expenses
   WHERE id = p_expense_id AND tenant_id = p_tenant_id AND ap_version = 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expense not found'; END IF;
  IF v_before.status NOT IN ('Draft', 'Menunggu Pembayaran') THEN
    RAISE EXCEPTION 'Only unpaid expenses can be cancelled';
  END IF;
  UPDATE public.expenses
     SET status = 'Dibatalkan', cancellation_reason = btrim(p_reason),
         cancelled_at = now(), cancelled_by = p_actor_user_id,
         updated_at = now(), updated_by = p_actor_user_id
   WHERE id = p_expense_id AND tenant_id = p_tenant_id AND ap_version = 1;
  INSERT INTO public.audit_logs(tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data)
  VALUES (p_tenant_id, p_actor_user_id, 'expense.cancelled', 'expense', p_expense_id::text,
    jsonb_build_object('code',v_before.code,'status',v_before.status,'amount',v_before.amount),
    jsonb_build_object('code',v_before.code,'status','Dibatalkan','reason',btrim(p_reason)));
END;
$function$;
REVOKE ALL ON FUNCTION public.cancel_expense_with_audit(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_expense_with_audit(uuid,uuid,uuid,text) TO service_role;
