-- Reconcile safe additive columns on existing Staging tables and tenant-safe expense cancellation.
-- Generated from the live Production catalog; no business rows are copied.
ALTER TABLE public."expense_categories" ADD COLUMN IF NOT EXISTS "expense_type" text DEFAULT 'company_payable'::text NOT NULL;
ALTER TABLE public."expense_categories" ADD COLUMN IF NOT EXISTS "calculation_method" text DEFAULT 'manual'::text NOT NULL;
ALTER TABLE public."expense_categories" ADD COLUMN IF NOT EXISTS "calculation_basis" text DEFAULT 'manual'::text NOT NULL;
ALTER TABLE public."expense_categories" ADD COLUMN IF NOT EXISTS "calculation_rate" numeric(18,6);
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "project_id" uuid;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "submitted_at" timestamptz;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "submitted_by" uuid;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "paid_amount" numeric;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "paid_at" timestamptz;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "paid_by" uuid;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "paid_method" text;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "recipient_name" text;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "recipient_supplier_id" uuid;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "ap_version" smallint DEFAULT 1 NOT NULL;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "rejection_reason" text;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "rejected_at" timestamptz;
ALTER TABLE public."expenses" ADD COLUMN IF NOT EXISTS "rejected_by" uuid;
ALTER TABLE public."fund_requests" ADD COLUMN IF NOT EXISTS "needed_by" date;
ALTER TABLE public."fund_requests" ADD COLUMN IF NOT EXISTS "requester_name" text;
ALTER TABLE public."fund_requests" ADD COLUMN IF NOT EXISTS "requester_role" text;
ALTER TABLE public."fund_requests" ADD COLUMN IF NOT EXISTS "rejected_at" timestamptz;
ALTER TABLE public."fund_requests" ADD COLUMN IF NOT EXISTS "rejected_by" uuid;
ALTER TABLE public."fund_requests" ADD COLUMN IF NOT EXISTS "rejection_reason" text;
ALTER TABLE public."fund_requests" ADD COLUMN IF NOT EXISTS "cancelled_at" timestamptz;
ALTER TABLE public."fund_requests" ADD COLUMN IF NOT EXISTS "cancelled_by" uuid;
ALTER TABLE public."fund_requests" ADD COLUMN IF NOT EXISTS "cancellation_reason" text;
ALTER TABLE public."inventory_lots" ADD COLUMN IF NOT EXISTS "is_problematic" boolean DEFAULT false NOT NULL;
ALTER TABLE public."inventory_lots" ADD COLUMN IF NOT EXISTS "problematic_reason" text;
ALTER TABLE public."inventory_lots" ADD COLUMN IF NOT EXISTS "problematic_at" timestamptz;
ALTER TABLE public."inventory_lots" ADD COLUMN IF NOT EXISTS "problematic_by" uuid;
ALTER TABLE public."inventory_lots" ADD COLUMN IF NOT EXISTS "is_cancelled" boolean DEFAULT false NOT NULL;
ALTER TABLE public."inventory_lots" ADD COLUMN IF NOT EXISTS "cancellation_reason" text;
ALTER TABLE public."inventory_lots" ADD COLUMN IF NOT EXISTS "cancelled_at" timestamptz;
ALTER TABLE public."inventory_lots" ADD COLUMN IF NOT EXISTS "cancelled_by" uuid;
ALTER TABLE public."inventory_lots" ADD COLUMN IF NOT EXISTS "is_returned" boolean DEFAULT false NOT NULL;
ALTER TABLE public."inventory_lots" ADD COLUMN IF NOT EXISTS "returned_at" timestamptz;
ALTER TABLE public."inventory_lots" ADD COLUMN IF NOT EXISTS "returned_by" uuid;
ALTER TABLE public."inventory_movements" ADD COLUMN IF NOT EXISTS "reason" text;
ALTER TABLE public."project_cash_ledger" ADD COLUMN IF NOT EXISTS "reversal_of" uuid;
ALTER TABLE public."project_cash_ledger" ADD COLUMN IF NOT EXISTS "expense_id" uuid;
ALTER TABLE public."project_cash_ledger" ADD COLUMN IF NOT EXISTS "expense_payment_id" uuid;
ALTER TABLE public."purchase_payment_requests" ADD COLUMN IF NOT EXISTS "rejected_at" timestamptz;
ALTER TABLE public."purchase_payment_requests" ADD COLUMN IF NOT EXISTS "rejected_by" uuid;
ALTER TABLE public."purchase_payment_requests" ADD COLUMN IF NOT EXISTS "rejection_reason" text;
ALTER TABLE public."purchase_receipts" ADD COLUMN IF NOT EXISTS "received_weight_kg" numeric;
ALTER TABLE public."purchase_receipts" ADD COLUMN IF NOT EXISTS "accepted_weight_kg" numeric;
ALTER TABLE public."purchase_receipts" ADD COLUMN IF NOT EXISTS "rejected_weight_kg" numeric;
ALTER TABLE public."purchase_receipts" ADD COLUMN IF NOT EXISTS "rejection_reason" text;
ALTER TABLE public."purchase_receipts" ADD COLUMN IF NOT EXISTS "gross_purchase_amount" numeric(18,2);
ALTER TABLE public."purchase_receipts" ADD COLUMN IF NOT EXISTS "supplier_credit_amount" numeric(18,2) DEFAULT 0 NOT NULL;
ALTER TABLE public."purchase_receipts" ADD COLUMN IF NOT EXISTS "net_purchase_amount" numeric(18,2);
ALTER TABLE public."purchase_requests" ADD COLUMN IF NOT EXISTS "estimated_value" numeric(8,4);
ALTER TABLE public."purchase_requests" ADD COLUMN IF NOT EXISTS "cancelled_at" timestamptz;
ALTER TABLE public."purchase_requests" ADD COLUMN IF NOT EXISTS "cancelled_by" uuid;
ALTER TABLE public."purchase_requests" ADD COLUMN IF NOT EXISTS "cancellation_reason" text;
ALTER TABLE public."sales_orders" ADD COLUMN IF NOT EXISTS "payment_terms_days" integer;
ALTER TABLE public."sales_orders" ADD COLUMN IF NOT EXISTS "pph_component_id" uuid;
ALTER TABLE public."sales_orders" ADD COLUMN IF NOT EXISTS "pph_rate" numeric(12,6);
ALTER TABLE public."sales_orders" ADD COLUMN IF NOT EXISTS "pph_amount" numeric(18,2);
ALTER TABLE public."sales_orders" ADD COLUMN IF NOT EXISTS "initial_ar_amount" numeric(18,2);
ALTER TABLE public."sales_orders" ADD COLUMN IF NOT EXISTS "due_date" date;

CREATE OR REPLACE FUNCTION public.cancel_expense_with_audit(p_expense_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_before public.expenses%rowtype;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 OR length(btrim(p_reason)) > 500 THEN
    RAISE EXCEPTION 'Cancellation reason must contain 1 to 500 characters';
  END IF;
  SELECT * INTO v_before
    FROM public.expenses
   WHERE id = p_expense_id AND tenant_id = p_tenant_id AND ap_version = 1
   FOR UPDATE;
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
$function$

REVOKE ALL ON FUNCTION public.cancel_expense_with_audit(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_expense_with_audit(uuid,uuid,uuid,text) TO service_role;
DROP FUNCTION IF EXISTS public.cancel_expense_with_audit(uuid,uuid,text);
