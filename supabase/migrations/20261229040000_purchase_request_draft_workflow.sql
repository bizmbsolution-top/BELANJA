-- Restore the purchase draft workflow without changing existing purchase records.
ALTER TABLE public.purchase_requests
  DROP CONSTRAINT IF EXISTS purchase_requests_status_check;
ALTER TABLE public.purchase_requests
  ADD CONSTRAINT purchase_requests_status_check
  CHECK (status = ANY (ARRAY['Draft'::text, 'Menunggu Barang'::text, 'Selesai'::text, 'Dibatalkan'::text]));

ALTER TABLE public.audit_logs
  DROP CONSTRAINT IF EXISTS audit_logs_action_check;
ALTER TABLE public.audit_logs
  ADD CONSTRAINT audit_logs_action_check
  CHECK (action = ANY (ARRAY[
    'user.created','user.access_updated','user.email_update_requested','user.email_updated','user.email_update_failed',
    'user.password_reset_requested','user.password_reset','user.password_reset_failed',
    'supplier.created','supplier.updated','purchase_category.created','purchase_category.updated',
    'warehouse.created','warehouse.updated','warehouse.projects_updated','expense_category.created','expense_category.updated',
    'uom.created','uom.updated','expense.created','expense.updated','expense.submitted','expense.paid','expense.cancelled',
    'expense.rejected','expense_document.uploaded','expense_document.deleted','expense.payment_evidence_uploaded',
    'project.created','project.updated','fund_request.created','fund_request.executed','fund_request.corrected',
    'fund_request_document.uploaded','fund_request.rejected','fund_request.cancelled',
    'purchase_request.created','purchase_request.draft_submitted','purchase_request.cancelled',
    'purchase_request.closed_after_full_rejection','purchase_receipt.created','purchase_receipt.updated',
    'purchase_receipt.accepted','purchase_receipt.rejected','purchase_receipt.cancelled','purchase_receipt.inspected',
    'purchase_payment.requested','purchase_payment.paid','purchase_payment.cancelled','purchase_payment.rejected',
    'purchase_receipt_document.uploaded','purchase_payment_document.uploaded','lot.created','lot.marked_problematic',
    'lot.restored_normal','lot.cancelled','lot.returned','lot.quarantined','customer.created','customer.updated',
    'sales_draft.created','sales.dispatched','sales.finalized','sales.ba_document_uploaded',
    'sales_expense_master.created','sales_expense_master.updated','sales.expenses_generated',
    'expense.sales_ba_draft_created','expense.sales_ba_submitted','sales_expense_period.closed',
    'sales.settlement_received','sales.invoice_deduction_created','sales.invoice_deduction_updated',
    'purchase_return.draft_created','purchase_return.posted','purchase_return.cancelled',
    'purchase_return.credit_decision_set','purchase_receipt.credit_applied','purchase_receipt.credit_reversed',
    'expense.ap_payment_posted','finance.opening_balance.set'
  ]));

CREATE OR REPLACE FUNCTION public.create_purchase_request_draft_with_audit(
  p_actor_user_id uuid,
  p_request_date date,
  p_project_id uuid,
  p_supplier_id uuid,
  p_warehouse_id uuid,
  p_category_id uuid,
  p_estimated_weight_kg numeric,
  p_estimated_value numeric,
  p_price_per_kg numeric,
  p_notes text
) RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id uuid;
BEGIN
  IF p_actor_user_id IS NULL THEN RAISE EXCEPTION 'Actor is required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project_id AND is_active) THEN
    RAISE EXCEPTION 'Project unavailable';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.suppliers WHERE id = p_supplier_id AND is_active) THEN
    RAISE EXCEPTION 'Supplier unavailable';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.purchase_categories WHERE id = p_category_id AND is_active) THEN
    RAISE EXCEPTION 'Category unavailable';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.warehouses w
    JOIN public.warehouse_projects wp ON wp.warehouse_id = w.id
    WHERE w.id = p_warehouse_id AND w.is_active AND wp.project_id = p_project_id
  ) THEN
    RAISE EXCEPTION 'Warehouse is not assigned to Project';
  END IF;
  IF p_request_date IS NULL OR p_estimated_weight_kg IS NULL OR p_estimated_weight_kg <= 0
     OR p_estimated_value IS NULL OR p_estimated_value < 0 OR p_estimated_value > 100
     OR p_price_per_kg IS NULL OR p_price_per_kg <= 0
     OR length(coalesce(p_notes, '')) > 1000 THEN
    RAISE EXCEPTION 'Invalid purchase draft data';
  END IF;

  INSERT INTO public.purchase_requests (
    request_date, project_id, supplier_id, warehouse_id, category_id,
    estimated_weight_kg, estimated_value, price_per_kg, notes, status, created_by, updated_by
  ) VALUES (
    p_request_date, p_project_id, p_supplier_id, p_warehouse_id, p_category_id,
    p_estimated_weight_kg, p_estimated_value, p_price_per_kg,
    nullif(left(btrim(coalesce(p_notes, '')), 1000), ''), 'Draft', p_actor_user_id, p_actor_user_id
  ) RETURNING id INTO v_id;

  INSERT INTO public.audit_logs (actor_user_id, action, entity_type, entity_id, after_data)
  VALUES (
    p_actor_user_id, 'purchase_request.created', 'purchase_request', v_id::text,
    jsonb_build_object(
      'status', 'Draft', 'project_id', p_project_id, 'supplier_id', p_supplier_id,
      'warehouse_id', p_warehouse_id, 'category_id', p_category_id,
      'estimated_weight_kg', p_estimated_weight_kg, 'estimated_value', p_estimated_value,
      'price_per_kg', p_price_per_kg
    )
  );
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.submit_purchase_request_draft_with_audit(
  p_purchase_request_id uuid,
  p_actor_user_id uuid
) RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_request public.purchase_requests%ROWTYPE;
BEGIN
  IF p_actor_user_id IS NULL THEN RAISE EXCEPTION 'Actor is required'; END IF;
  SELECT * INTO v_request
  FROM public.purchase_requests
  WHERE id = p_purchase_request_id
  FOR UPDATE;
  IF NOT FOUND OR v_request.status <> 'Draft' THEN
    RAISE EXCEPTION 'Draft not found or already submitted';
  END IF;

  UPDATE public.purchase_requests
  SET status = 'Menunggu Barang', updated_by = p_actor_user_id, updated_at = now()
  WHERE id = p_purchase_request_id AND status = 'Draft';

  INSERT INTO public.audit_logs (actor_user_id, action, entity_type, entity_id, before_data, after_data)
  VALUES (
    p_actor_user_id, 'purchase_request.draft_submitted', 'purchase_request', p_purchase_request_id::text,
    jsonb_build_object('status', 'Draft'),
    jsonb_build_object('status', 'Menunggu Barang', 'code', v_request.code)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_purchase_request_draft_with_audit(uuid,date,uuid,uuid,uuid,uuid,numeric,numeric,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_purchase_request_draft_with_audit(uuid,date,uuid,uuid,uuid,uuid,numeric,numeric,numeric,text) TO service_role;
REVOKE ALL ON FUNCTION public.submit_purchase_request_draft_with_audit(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_purchase_request_draft_with_audit(uuid,uuid) TO service_role;
