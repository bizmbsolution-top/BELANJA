-- Add Production catalog tables absent from Staging. No rows copied.
CREATE SEQUENCE IF NOT EXISTS public.purchase_return_code_seq AS bigint START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;

CREATE TABLE IF NOT EXISTS public."ap_schema_versions" (
  "version" text NOT NULL,
  "installed_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public."expense_items" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "expense_id" uuid NOT NULL,
  "line_number" integer NOT NULL,
  "expense_category_id" uuid NOT NULL,
  "description" text NOT NULL,
  "amount" numeric(18,2) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" uuid,
  "formula_method" text,
  "formula_basis" text,
  "formula_rate" numeric(18,6),
  "formula_base_value" numeric(18,6),
  "formula_result" numeric(18,2),
  "formula_snapshot" jsonb
);

CREATE TABLE IF NOT EXISTS public."expense_payment_documents" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "expense_id" uuid NOT NULL,
  "storage_path" text NOT NULL,
  "file_name" text NOT NULL,
  "mime_type" text NOT NULL,
  "file_size" bigint NOT NULL,
  "uploaded_by" uuid NOT NULL,
  "uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
  "tenant_id" uuid NOT NULL
);

CREATE TABLE IF NOT EXISTS public."expense_payment_evidence" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "expense_payment_id" uuid NOT NULL,
  "object_path" text NOT NULL,
  "original_file_name" text NOT NULL,
  "mime_type" text NOT NULL,
  "byte_size" bigint NOT NULL,
  "sha256" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "uploaded_by" uuid
);

CREATE TABLE IF NOT EXISTS public."expense_payments" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "expense_id" uuid NOT NULL,
  "payment_date" date DEFAULT CURRENT_DATE NOT NULL,
  "amount" numeric(18,2) NOT NULL,
  "payment_channel" text DEFAULT 'Cashier'::text NOT NULL,
  "payment_method" text DEFAULT 'Tunai'::text NOT NULL,
  "cashier_project_id" uuid NOT NULL,
  "payment_reference" text,
  "notes" text,
  "status" text DEFAULT 'Posted'::text NOT NULL,
  "reversed_at" timestamp with time zone,
  "reversed_by" uuid,
  "reversal_reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid,
  "supplier_bank_account_id" uuid,
  "source_bank_name" text,
  "source_account_name" text,
  "source_account_number" text,
  "recipient_bank_name" text,
  "recipient_account_name" text,
  "recipient_account_number" text,
  "fund_request_id" uuid
);

CREATE TABLE IF NOT EXISTS public."finance_cash_ledger" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "entry_type" text NOT NULL,
  "amount" numeric(18,2) NOT NULL,
  "transaction_at" timestamp with time zone NOT NULL,
  "description" text NOT NULL,
  "reference_code" text,
  "source_type" text NOT NULL,
  "source_id" uuid,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public."inventory_lot_quarantine_documents" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "quarantine_id" uuid NOT NULL,
  "storage_path" text NOT NULL,
  "file_name" text NOT NULL,
  "mime_type" text NOT NULL,
  "file_size" bigint NOT NULL,
  "created_by" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public."inventory_lot_quarantines" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "lot_id" uuid NOT NULL,
  "quarantined_weight_kg" numeric NOT NULL,
  "returned_weight_kg" numeric DEFAULT 0 NOT NULL,
  "released_weight_kg" numeric DEFAULT 0 NOT NULL,
  "reason" text NOT NULL,
  "status" text DEFAULT 'Active'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid NOT NULL,
  "closed_at" timestamp with time zone,
  "closed_by" uuid
);

CREATE TABLE IF NOT EXISTS public."notification_preferences" (
  "tenant_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "sound_enabled" boolean DEFAULT true NOT NULL,
  "push_enabled" boolean DEFAULT false NOT NULL,
  "quiet_mode_enabled" boolean DEFAULT false NOT NULL,
  "quiet_mode_start" time without time zone,
  "quiet_mode_end" time without time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public."notification_push_subscriptions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "endpoint" text NOT NULL,
  "p256dh_key" text NOT NULL,
  "auth_key" text NOT NULL,
  "expiration_time" timestamp with time zone,
  "device_label" text,
  "user_agent" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "revoked_at" timestamp with time zone
);

CREATE TABLE IF NOT EXISTS public."notifications" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "recipient_user_id" uuid NOT NULL,
  "actor_user_id" uuid,
  "event_key" text NOT NULL,
  "title" text NOT NULL,
  "body" text DEFAULT ''::text NOT NULL,
  "entity_type" text,
  "entity_id" text,
  "target_path" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "dedupe_key" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "read_at" timestamp with time zone
);

CREATE TABLE IF NOT EXISTS public."purchase_receipt_credit_allocations" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "receipt_id" uuid NOT NULL,
  "supplier_credit_id" uuid NOT NULL,
  "amount" numeric(18,2) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid,
  "is_reversed" boolean DEFAULT false NOT NULL,
  "reversed_at" timestamp with time zone,
  "reversed_by" uuid,
  "reversal_reason" text
);

CREATE TABLE IF NOT EXISTS public."purchase_return_items" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "purchase_return_id" uuid NOT NULL,
  "quarantine_id" uuid NOT NULL,
  "lot_id" uuid NOT NULL,
  "weight_kg" numeric NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public."purchase_return_supplier_credits" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "purchase_return_id" uuid NOT NULL,
  "purchase_return_item_id" uuid NOT NULL,
  "supplier_id" uuid NOT NULL,
  "source_purchase_request_id" uuid NOT NULL,
  "source_lot_id" uuid NOT NULL,
  "returned_weight_kg" numeric(18,3) NOT NULL,
  "unit_price_per_kg" numeric(18,2) NOT NULL,
  "credit_amount" numeric(18,2) NOT NULL,
  "remaining_amount" numeric(18,2) NOT NULL,
  "decision" text DEFAULT 'pending'::text NOT NULL,
  "status" text DEFAULT 'pending_decision'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid,
  "decided_at" timestamp with time zone,
  "decided_by" uuid
);

CREATE TABLE IF NOT EXISTS public."purchase_returns" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "code" text DEFAULT ('RTB-'::text || lpad((nextval('purchase_return_code_seq'::regclass))::text, 6, '0'::text)) NOT NULL,
  "tenant_id" uuid NOT NULL,
  "status" text DEFAULT 'Draft'::text NOT NULL,
  "return_date" date DEFAULT CURRENT_DATE NOT NULL,
  "reason" text NOT NULL,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid NOT NULL,
  "posted_at" timestamp with time zone,
  "posted_by" uuid,
  "cancelled_at" timestamp with time zone,
  "cancelled_by" uuid
);

CREATE TABLE IF NOT EXISTS public."sales_invoice_deduction_components" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "customer_id" uuid,
  "code" text NOT NULL,
  "name" text NOT NULL,
  "calculation_method" text NOT NULL,
  "default_value" numeric(18,4) DEFAULT 0 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "sort_order" integer DEFAULT 100 NOT NULL,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" uuid,
  "tenant_id" uuid NOT NULL
);

CREATE TABLE IF NOT EXISTS public."sales_order_receipts" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "request_id" uuid NOT NULL,
  "sales_order_id" uuid NOT NULL,
  "amount" numeric(18,2) NOT NULL,
  "received_at" timestamp with time zone NOT NULL,
  "payment_method" text NOT NULL,
  "payment_reference" text,
  "notes" text,
  "evidence_storage_path" text,
  "evidence_file_name" text,
  "created_by" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public."sales_order_settlement_deductions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "settlement_id" uuid NOT NULL,
  "component_id" uuid,
  "component_code" text NOT NULL,
  "component_name" text NOT NULL,
  "calculation_method" text NOT NULL,
  "rate_value" numeric(18,4) DEFAULT 0 NOT NULL,
  "base_amount" numeric(18,2) DEFAULT 0 NOT NULL,
  "deduction_amount" numeric(18,2) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "created_by" uuid
);

CREATE TABLE IF NOT EXISTS public."sales_order_settlements" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "sales_order_id" uuid NOT NULL,
  "amount" numeric(18,2) NOT NULL,
  "payment_method" text NOT NULL,
  "payment_reference" text,
  "notes" text,
  "received_at" timestamp with time zone NOT NULL,
  "received_by" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "gross_amount" numeric(18,2) NOT NULL,
  "total_deductions" numeric(18,2) DEFAULT 0 NOT NULL,
  "evidence_storage_path" text,
  "evidence_file_name" text,
  "tenant_id" uuid NOT NULL
);

CREATE TABLE IF NOT EXISTS public."supplier_bank_accounts" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "supplier_id" uuid NOT NULL,
  "bank_name" text NOT NULL,
  "account_name" text NOT NULL,
  "account_number" text NOT NULL,
  "is_primary" boolean DEFAULT false NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" uuid
);

ALTER TABLE public."expense_payment_documents" ADD CONSTRAINT "expense_payment_documents_expense_id_fkey" FOREIGN KEY (expense_id) REFERENCES expenses(id) ON DELETE RESTRICT;

ALTER TABLE public."expense_payment_documents" ADD CONSTRAINT "expense_payment_documents_file_size_check" CHECK (file_size > 0 AND file_size <= 10485760);

ALTER TABLE public."expense_payment_documents" ADD CONSTRAINT "expense_payment_documents_mime_type_check" CHECK (mime_type = ANY (ARRAY['application/pdf'::text, 'image/jpeg'::text, 'image/png'::text]));

ALTER TABLE public."expense_payment_documents" ADD CONSTRAINT "expense_payment_documents_pkey" PRIMARY KEY (id);

ALTER TABLE public."expense_payment_documents" ADD CONSTRAINT "expense_payment_documents_storage_path_key" UNIQUE (storage_path);

ALTER TABLE public."expense_payment_documents" ADD CONSTRAINT "expense_payment_documents_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id);

ALTER TABLE public."expense_payment_documents" ADD CONSTRAINT "expense_payment_documents_uploaded_by_fkey" FOREIGN KEY (uploaded_by) REFERENCES auth.users(id);

ALTER TABLE public."sales_invoice_deduction_components" ADD CONSTRAINT "sales_invoice_deduction_components_calculation_method_check" CHECK (calculation_method = ANY (ARRAY['percent'::text, 'fixed'::text]));

ALTER TABLE public."sales_invoice_deduction_components" ADD CONSTRAINT "sales_invoice_deduction_components_default_value_check" CHECK (default_value >= 0::numeric);

ALTER TABLE public."sales_invoice_deduction_components" ADD CONSTRAINT "sales_invoice_deduction_components_pkey" PRIMARY KEY (id);

ALTER TABLE public."sales_invoice_deduction_components" ADD CONSTRAINT "sales_invoice_deduction_components_tenant_customer_fkey" FOREIGN KEY (tenant_id, customer_id) REFERENCES customers(tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE public."sales_invoice_deduction_components" ADD CONSTRAINT "sales_invoice_deduction_components_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id);

ALTER TABLE public."sales_order_settlements" ADD CONSTRAINT "sales_order_settlements_amount_check" CHECK (amount > 0::numeric);

ALTER TABLE public."sales_order_settlements" ADD CONSTRAINT "sales_order_settlements_notes_length" CHECK (notes IS NULL OR length(notes) <= 500);

ALTER TABLE public."sales_order_settlements" ADD CONSTRAINT "sales_order_settlements_payment_method_check" CHECK (payment_method = ANY (ARRAY['Transfer'::text, 'Tunai'::text]));

ALTER TABLE public."sales_order_settlements" ADD CONSTRAINT "sales_order_settlements_pkey" PRIMARY KEY (id);

ALTER TABLE public."sales_order_settlements" ADD CONSTRAINT "sales_order_settlements_reference_length" CHECK (payment_reference IS NULL OR length(payment_reference) <= 120);

ALTER TABLE public."sales_order_settlements" ADD CONSTRAINT "sales_order_settlements_sales_order_id_fkey" FOREIGN KEY (sales_order_id) REFERENCES sales_orders(id) ON DELETE RESTRICT;

ALTER TABLE public."sales_order_settlements" ADD CONSTRAINT "sales_order_settlements_sales_order_id_key" UNIQUE (sales_order_id);

ALTER TABLE public."sales_order_settlements" ADD CONSTRAINT "sales_order_settlements_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id);

ALTER TABLE public."sales_order_settlement_deductions" ADD CONSTRAINT "sales_order_settlement_deductions_calculation_method_check" CHECK (calculation_method = ANY (ARRAY['percent'::text, 'fixed'::text]));

ALTER TABLE public."sales_order_settlement_deductions" ADD CONSTRAINT "sales_order_settlement_deductions_component_id_fkey" FOREIGN KEY (component_id) REFERENCES sales_invoice_deduction_components(id) ON DELETE SET NULL;

ALTER TABLE public."sales_order_settlement_deductions" ADD CONSTRAINT "sales_order_settlement_deductions_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id);

ALTER TABLE public."sales_order_settlement_deductions" ADD CONSTRAINT "sales_order_settlement_deductions_deduction_amount_check" CHECK (deduction_amount >= 0::numeric);

ALTER TABLE public."sales_order_settlement_deductions" ADD CONSTRAINT "sales_order_settlement_deductions_pkey" PRIMARY KEY (id);

ALTER TABLE public."sales_order_settlement_deductions" ADD CONSTRAINT "sales_order_settlement_deductions_settlement_id_fkey" FOREIGN KEY (settlement_id) REFERENCES sales_order_settlements(id) ON DELETE RESTRICT;

ALTER TABLE public."sales_order_settlement_deductions" ADD CONSTRAINT "sales_order_settlement_deductions_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id);

ALTER TABLE public."purchase_returns" ADD CONSTRAINT "purchase_returns_cancelled_by_fkey" FOREIGN KEY (cancelled_by) REFERENCES auth.users(id);

ALTER TABLE public."purchase_returns" ADD CONSTRAINT "purchase_returns_code_key" UNIQUE (code);

ALTER TABLE public."purchase_returns" ADD CONSTRAINT "purchase_returns_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id);

ALTER TABLE public."purchase_returns" ADD CONSTRAINT "purchase_returns_pkey" PRIMARY KEY (id);

ALTER TABLE public."purchase_returns" ADD CONSTRAINT "purchase_returns_posted_by_fkey" FOREIGN KEY (posted_by) REFERENCES auth.users(id);

ALTER TABLE public."purchase_returns" ADD CONSTRAINT "purchase_returns_reason_check" CHECK (length(btrim(reason)) >= 3);

ALTER TABLE public."purchase_returns" ADD CONSTRAINT "purchase_returns_status_check" CHECK (status = ANY (ARRAY['Draft'::text, 'Posted'::text, 'Cancelled'::text]));

ALTER TABLE public."purchase_returns" ADD CONSTRAINT "purchase_returns_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id);

ALTER TABLE public."purchase_return_items" ADD CONSTRAINT "purchase_return_items_lot_id_fkey" FOREIGN KEY (lot_id) REFERENCES inventory_lots(id) ON DELETE RESTRICT;

ALTER TABLE public."purchase_return_items" ADD CONSTRAINT "purchase_return_items_pkey" PRIMARY KEY (id);

ALTER TABLE public."purchase_return_items" ADD CONSTRAINT "purchase_return_items_purchase_return_id_fkey" FOREIGN KEY (purchase_return_id) REFERENCES purchase_returns(id) ON DELETE RESTRICT;

ALTER TABLE public."purchase_return_items" ADD CONSTRAINT "purchase_return_items_quarantine_id_fkey" FOREIGN KEY (quarantine_id) REFERENCES inventory_lot_quarantines(id) ON DELETE RESTRICT;

ALTER TABLE public."purchase_return_items" ADD CONSTRAINT "purchase_return_items_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id);

ALTER TABLE public."purchase_return_items" ADD CONSTRAINT "purchase_return_items_weight_kg_check" CHECK (weight_kg > 0::numeric);

ALTER TABLE public."inventory_lot_quarantines" ADD CONSTRAINT "inventory_lot_quarantines_closed_by_fkey" FOREIGN KEY (closed_by) REFERENCES auth.users(id);

ALTER TABLE public."inventory_lot_quarantines" ADD CONSTRAINT "inventory_lot_quarantines_consumed_check" CHECK ((returned_weight_kg + released_weight_kg) <= (quarantined_weight_kg + 0.0001));

ALTER TABLE public."inventory_lot_quarantines" ADD CONSTRAINT "inventory_lot_quarantines_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id);

ALTER TABLE public."inventory_lot_quarantines" ADD CONSTRAINT "inventory_lot_quarantines_lot_id_fkey" FOREIGN KEY (lot_id) REFERENCES inventory_lots(id) ON DELETE RESTRICT;

ALTER TABLE public."inventory_lot_quarantines" ADD CONSTRAINT "inventory_lot_quarantines_pkey" PRIMARY KEY (id);

ALTER TABLE public."inventory_lot_quarantines" ADD CONSTRAINT "inventory_lot_quarantines_quarantined_weight_kg_check" CHECK (quarantined_weight_kg > 0::numeric);

ALTER TABLE public."inventory_lot_quarantines" ADD CONSTRAINT "inventory_lot_quarantines_reason_check" CHECK (length(btrim(reason)) >= 3);

ALTER TABLE public."inventory_lot_quarantines" ADD CONSTRAINT "inventory_lot_quarantines_released_weight_kg_check" CHECK (released_weight_kg >= 0::numeric);

ALTER TABLE public."inventory_lot_quarantines" ADD CONSTRAINT "inventory_lot_quarantines_returned_weight_kg_check" CHECK (returned_weight_kg >= 0::numeric);

ALTER TABLE public."inventory_lot_quarantines" ADD CONSTRAINT "inventory_lot_quarantines_status_check" CHECK (status = ANY (ARRAY['Active'::text, 'Closed'::text]));

ALTER TABLE public."inventory_lot_quarantines" ADD CONSTRAINT "inventory_lot_quarantines_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id);

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credit_source_purchase_request_id_fkey" FOREIGN KEY (source_purchase_request_id) REFERENCES purchase_requests(id) ON DELETE RESTRICT;

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_credit_amount_check" CHECK (credit_amount > 0::numeric);

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_decision_check" CHECK (decision = ANY (ARRAY['pending'::text, 'replacement'::text, 'refund'::text]));

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_pkey" PRIMARY KEY (id);

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_purchase_return_id_fkey" FOREIGN KEY (purchase_return_id) REFERENCES purchase_returns(id) ON DELETE RESTRICT;

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_purchase_return_item_id_fkey" FOREIGN KEY (purchase_return_item_id) REFERENCES purchase_return_items(id) ON DELETE RESTRICT;

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_purchase_return_item_id_key" UNIQUE (purchase_return_item_id);

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_remaining_amount_check" CHECK (remaining_amount >= 0::numeric);

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_returned_weight_kg_check" CHECK (returned_weight_kg > 0::numeric);

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_source_lot_id_fkey" FOREIGN KEY (source_lot_id) REFERENCES inventory_lots(id) ON DELETE RESTRICT;

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_status_check" CHECK (status = ANY (ARRAY['pending_decision'::text, 'available'::text, 'partially_used'::text, 'used'::text, 'refund_pending'::text, 'refunded'::text]));

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_supplier_id_fkey" FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT;

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id);

ALTER TABLE public."purchase_return_supplier_credits" ADD CONSTRAINT "purchase_return_supplier_credits_unit_price_per_kg_check" CHECK (unit_price_per_kg > 0::numeric);

ALTER TABLE public."purchase_receipt_credit_allocations" ADD CONSTRAINT "purchase_receipt_credit_allocations_amount_check" CHECK (amount > 0::numeric);

ALTER TABLE public."purchase_receipt_credit_allocations" ADD CONSTRAINT "purchase_receipt_credit_allocations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."purchase_receipt_credit_allocations" ADD CONSTRAINT "purchase_receipt_credit_allocations_pkey" PRIMARY KEY (id);

ALTER TABLE public."purchase_receipt_credit_allocations" ADD CONSTRAINT "purchase_receipt_credit_allocations_receipt_id_fkey" FOREIGN KEY (receipt_id) REFERENCES purchase_receipts(id) ON DELETE RESTRICT;

ALTER TABLE public."purchase_receipt_credit_allocations" ADD CONSTRAINT "purchase_receipt_credit_allocations_receipt_id_key" UNIQUE (receipt_id);

ALTER TABLE public."purchase_receipt_credit_allocations" ADD CONSTRAINT "purchase_receipt_credit_allocations_reversed_by_fkey" FOREIGN KEY (reversed_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."purchase_receipt_credit_allocations" ADD CONSTRAINT "purchase_receipt_credit_allocations_supplier_credit_id_fkey" FOREIGN KEY (supplier_credit_id) REFERENCES purchase_return_supplier_credits(id) ON DELETE RESTRICT;

ALTER TABLE public."purchase_receipt_credit_allocations" ADD CONSTRAINT "purchase_receipt_credit_allocations_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id);

ALTER TABLE public."inventory_lot_quarantine_documents" ADD CONSTRAINT "inventory_lot_quarantine_documents_file_size_check" CHECK (file_size > 0 AND file_size <= 10485760);

ALTER TABLE public."inventory_lot_quarantine_documents" ADD CONSTRAINT "inventory_lot_quarantine_documents_mime_type_check" CHECK (mime_type = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/webp'::text]));

ALTER TABLE public."inventory_lot_quarantine_documents" ADD CONSTRAINT "inventory_lot_quarantine_documents_pkey" PRIMARY KEY (id);

ALTER TABLE public."inventory_lot_quarantine_documents" ADD CONSTRAINT "inventory_lot_quarantine_documents_quarantine_id_fkey" FOREIGN KEY (quarantine_id) REFERENCES inventory_lot_quarantines(id) ON DELETE RESTRICT;

ALTER TABLE public."inventory_lot_quarantine_documents" ADD CONSTRAINT "inventory_lot_quarantine_documents_storage_path_key" UNIQUE (storage_path);

ALTER TABLE public."ap_schema_versions" ADD CONSTRAINT "ap_schema_versions_pkey" PRIMARY KEY (version);

ALTER TABLE public."expense_payment_evidence" ADD CONSTRAINT "expense_payment_evidence_byte_size_check" CHECK (byte_size > 0);

ALTER TABLE public."expense_payment_evidence" ADD CONSTRAINT "expense_payment_evidence_object_path_check" CHECK (length(btrim(object_path)) > 0);

ALTER TABLE public."expense_payment_evidence" ADD CONSTRAINT "expense_payment_evidence_object_path_unique" UNIQUE (tenant_id, object_path);

ALTER TABLE public."expense_payment_evidence" ADD CONSTRAINT "expense_payment_evidence_original_file_name_check" CHECK (length(btrim(original_file_name)) > 0);

ALTER TABLE public."expense_payment_evidence" ADD CONSTRAINT "expense_payment_evidence_pkey" PRIMARY KEY (id);

ALTER TABLE public."expense_payment_evidence" ADD CONSTRAINT "expense_payment_evidence_sha256_check" CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'::text);

ALTER TABLE public."expense_payment_evidence" ADD CONSTRAINT "expense_payment_evidence_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT;

ALTER TABLE public."expense_payment_evidence" ADD CONSTRAINT "expense_payment_evidence_tenant_payment_fk" FOREIGN KEY (tenant_id, expense_payment_id) REFERENCES expense_payments(tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE public."expense_payment_evidence" ADD CONSTRAINT "expense_payment_evidence_uploaded_by_fkey" FOREIGN KEY (uploaded_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."supplier_bank_accounts" ADD CONSTRAINT "supplier_bank_accounts_account_name_check" CHECK (length(btrim(account_name)) >= 2 AND length(btrim(account_name)) <= 160);

ALTER TABLE public."supplier_bank_accounts" ADD CONSTRAINT "supplier_bank_accounts_account_number_check" CHECK (length(btrim(account_number)) >= 3 AND length(btrim(account_number)) <= 60);

ALTER TABLE public."supplier_bank_accounts" ADD CONSTRAINT "supplier_bank_accounts_bank_name_check" CHECK (length(btrim(bank_name)) >= 2 AND length(btrim(bank_name)) <= 100);

ALTER TABLE public."supplier_bank_accounts" ADD CONSTRAINT "supplier_bank_accounts_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."supplier_bank_accounts" ADD CONSTRAINT "supplier_bank_accounts_pkey" PRIMARY KEY (id);

ALTER TABLE public."supplier_bank_accounts" ADD CONSTRAINT "supplier_bank_accounts_supplier_fk" FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers(tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE public."supplier_bank_accounts" ADD CONSTRAINT "supplier_bank_accounts_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT;

ALTER TABLE public."supplier_bank_accounts" ADD CONSTRAINT "supplier_bank_accounts_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."expense_items" ADD CONSTRAINT "expense_items_amount_check" CHECK (amount > 0::numeric);

ALTER TABLE public."expense_items" ADD CONSTRAINT "expense_items_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."expense_items" ADD CONSTRAINT "expense_items_description_check" CHECK (description IS NOT NULL);

ALTER TABLE public."expense_items" ADD CONSTRAINT "expense_items_formula_method_check" CHECK (formula_method IS NULL OR (formula_method = ANY (ARRAY['manual'::text, 'percentage'::text, 'per_kg'::text, 'per_grade_point'::text, 'per_kg_grade'::text, 'per_transaction'::text, 'fixed'::text])));

ALTER TABLE public."expense_items" ADD CONSTRAINT "expense_items_line_number_check" CHECK (line_number > 0);

ALTER TABLE public."expense_items" ADD CONSTRAINT "expense_items_pkey" PRIMARY KEY (id);

ALTER TABLE public."expense_items" ADD CONSTRAINT "expense_items_tenant_category_fk" FOREIGN KEY (tenant_id, expense_category_id) REFERENCES expense_categories(tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE public."expense_items" ADD CONSTRAINT "expense_items_tenant_expense_fk" FOREIGN KEY (tenant_id, expense_id) REFERENCES expenses(tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE public."expense_items" ADD CONSTRAINT "expense_items_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT;

ALTER TABLE public."expense_items" ADD CONSTRAINT "expense_items_tenant_line_unique" UNIQUE (tenant_id, expense_id, line_number);

ALTER TABLE public."expense_items" ADD CONSTRAINT "expense_items_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."sales_order_receipts" ADD CONSTRAINT "sales_order_receipts_amount_check" CHECK (amount > 0::numeric AND amount = round(amount, 2));

ALTER TABLE public."sales_order_receipts" ADD CONSTRAINT "sales_order_receipts_payment_method_check" CHECK (payment_method = ANY (ARRAY['Transfer'::text, 'Tunai'::text]));

ALTER TABLE public."sales_order_receipts" ADD CONSTRAINT "sales_order_receipts_pkey" PRIMARY KEY (id);

ALTER TABLE public."sales_order_receipts" ADD CONSTRAINT "sales_order_receipts_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;

ALTER TABLE public."sales_order_receipts" ADD CONSTRAINT "sales_order_receipts_tenant_order_fkey" FOREIGN KEY (tenant_id, sales_order_id) REFERENCES sales_orders(tenant_id, id) ON DELETE CASCADE;

ALTER TABLE public."sales_order_receipts" ADD CONSTRAINT "sales_order_receipts_tenant_request_key" UNIQUE (tenant_id, request_id);

ALTER TABLE public."finance_cash_ledger" ADD CONSTRAINT "finance_cash_ledger_amount_check" CHECK (amount >= 0::numeric);

ALTER TABLE public."finance_cash_ledger" ADD CONSTRAINT "finance_cash_ledger_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."finance_cash_ledger" ADD CONSTRAINT "finance_cash_ledger_entry_source_check" CHECK (entry_type = 'opening_balance'::text AND source_type = 'opening_balance'::text AND source_id IS NULL OR entry_type = 'credit'::text AND (source_type = ANY (ARRAY['sales_order_settlement'::text, 'sales_order_receipt'::text, 'project_cash_reversal'::text, 'bank_ap_payment_reversal'::text])) OR entry_type = 'debit'::text AND (source_type = ANY (ARRAY['fund_request'::text, 'bank_ap_payment'::text])));

ALTER TABLE public."finance_cash_ledger" ADD CONSTRAINT "finance_cash_ledger_entry_type_check" CHECK (entry_type = ANY (ARRAY['opening_balance'::text, 'credit'::text, 'debit'::text]));

ALTER TABLE public."finance_cash_ledger" ADD CONSTRAINT "finance_cash_ledger_nonzero_movement" CHECK (entry_type = 'opening_balance'::text OR amount > 0::numeric);

ALTER TABLE public."finance_cash_ledger" ADD CONSTRAINT "finance_cash_ledger_pkey" PRIMARY KEY (id);

ALTER TABLE public."finance_cash_ledger" ADD CONSTRAINT "finance_cash_ledger_source_type_check" CHECK (source_type = ANY (ARRAY['opening_balance'::text, 'fund_request'::text, 'sales_order_settlement'::text, 'sales_order_receipt'::text, 'project_cash_reversal'::text, 'bank_ap_payment'::text, 'bank_ap_payment_reversal'::text]));

ALTER TABLE public."finance_cash_ledger" ADD CONSTRAINT "finance_cash_ledger_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_amount_check" CHECK (amount > 0::numeric);

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_bank_snapshot_check" CHECK (payment_method = 'Tunai'::text AND supplier_bank_account_id IS NULL AND source_bank_name IS NULL AND source_account_name IS NULL AND source_account_number IS NULL AND recipient_bank_name IS NULL AND recipient_account_name IS NULL AND recipient_account_number IS NULL OR payment_method = 'Transfer Bank'::text AND supplier_bank_account_id IS NOT NULL AND length(btrim(COALESCE(source_bank_name, ''::text))) > 0 AND length(btrim(COALESCE(source_account_name, ''::text))) > 0 AND length(btrim(COALESCE(source_account_number, ''::text))) > 0 AND length(btrim(COALESCE(recipient_bank_name, ''::text))) > 0 AND length(btrim(COALESCE(recipient_account_name, ''::text))) > 0 AND length(btrim(COALESCE(recipient_account_number, ''::text))) > 0);

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_fund_request_id_fkey" FOREIGN KEY (fund_request_id) REFERENCES fund_requests(id) ON DELETE RESTRICT;

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_payment_channel_check" CHECK (payment_channel = 'Cashier'::text);

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_payment_method_check" CHECK (payment_method = ANY (ARRAY['Tunai'::text, 'Transfer Bank'::text]));

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_pkey" PRIMARY KEY (id);

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_reversal_fields_check" CHECK (status = 'Posted'::text AND reversed_at IS NULL AND reversed_by IS NULL AND reversal_reason IS NULL OR status = 'Reversed'::text AND reversed_at IS NOT NULL AND reversed_by IS NOT NULL AND length(btrim(COALESCE(reversal_reason, ''::text))) > 0);

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_reversed_by_fkey" FOREIGN KEY (reversed_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_status_check" CHECK (status = ANY (ARRAY['Posted'::text, 'Reversed'::text]));

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_supplier_bank_account_fk" FOREIGN KEY (supplier_bank_account_id) REFERENCES supplier_bank_accounts(id) ON DELETE RESTRICT;

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_tenant_expense_fk" FOREIGN KEY (tenant_id, expense_id) REFERENCES expenses(tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT;

ALTER TABLE public."expense_payments" ADD CONSTRAINT "expense_payments_tenant_project_fk" FOREIGN KEY (tenant_id, cashier_project_id) REFERENCES projects(tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE public."notifications" ADD CONSTRAINT "notifications_actor_user_id_fkey" FOREIGN KEY (actor_user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public."notifications" ADD CONSTRAINT "notifications_body_length" CHECK (char_length(body) <= 2000);

ALTER TABLE public."notifications" ADD CONSTRAINT "notifications_dedupe_unique" UNIQUE (tenant_id, recipient_user_id, dedupe_key);

ALTER TABLE public."notifications" ADD CONSTRAINT "notifications_event_key_length" CHECK (char_length(event_key) >= 1 AND char_length(event_key) <= 100);

ALTER TABLE public."notifications" ADD CONSTRAINT "notifications_metadata_object" CHECK (jsonb_typeof(metadata) = 'object'::text);

ALTER TABLE public."notifications" ADD CONSTRAINT "notifications_pkey" PRIMARY KEY (id);

ALTER TABLE public."notifications" ADD CONSTRAINT "notifications_recipient_user_id_fkey" FOREIGN KEY (recipient_user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE public."notifications" ADD CONSTRAINT "notifications_target_path_local" CHECK (target_path IS NULL OR "left"(target_path, 1) = '/'::text AND "left"(target_path, 2) <> '//'::text);

ALTER TABLE public."notifications" ADD CONSTRAINT "notifications_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;

ALTER TABLE public."notifications" ADD CONSTRAINT "notifications_title_length" CHECK (char_length(title) >= 1 AND char_length(title) <= 160);

ALTER TABLE public."notification_preferences" ADD CONSTRAINT "notification_preferences_pkey" PRIMARY KEY (tenant_id, user_id);

ALTER TABLE public."notification_preferences" ADD CONSTRAINT "notification_preferences_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;

ALTER TABLE public."notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE public."notification_preferences" ADD CONSTRAINT "notification_quiet_hours_pair" CHECK (quiet_mode_start IS NULL AND quiet_mode_end IS NULL OR quiet_mode_start IS NOT NULL AND quiet_mode_end IS NOT NULL);

ALTER TABLE public."notification_push_subscriptions" ADD CONSTRAINT "notification_push_endpoint_nonempty" CHECK (length(endpoint) > 0);

ALTER TABLE public."notification_push_subscriptions" ADD CONSTRAINT "notification_push_keys_nonempty" CHECK (length(p256dh_key) > 0 AND length(auth_key) > 0);

ALTER TABLE public."notification_push_subscriptions" ADD CONSTRAINT "notification_push_subscriptions_endpoint_key" UNIQUE (endpoint);

ALTER TABLE public."notification_push_subscriptions" ADD CONSTRAINT "notification_push_subscriptions_pkey" PRIMARY KEY (id);

ALTER TABLE public."notification_push_subscriptions" ADD CONSTRAINT "notification_push_subscriptions_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;

ALTER TABLE public."notification_push_subscriptions" ADD CONSTRAINT "notification_push_subscriptions_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

CREATE INDEX expense_payment_documents_expense_idx ON public.expense_payment_documents USING btree (expense_id, uploaded_at);

CREATE INDEX expense_payment_documents_tenant_id_idx ON public.expense_payment_documents USING btree (tenant_id);

CREATE INDEX sales_invoice_deduction_components_customer_active_idx ON public.sales_invoice_deduction_components USING btree (customer_id, is_active, sort_order);

CREATE INDEX sales_invoice_deduction_components_tenant_id_idx ON public.sales_invoice_deduction_components USING btree (tenant_id);

CREATE UNIQUE INDEX sales_invoice_deduction_components_tenant_customer_code_uq ON public.sales_invoice_deduction_components USING btree (tenant_id, COALESCE(customer_id, '00000000-0000-0000-0000-000000000000'::uuid), upper(code));

CREATE INDEX sales_order_settlements_tenant_id_idx ON public.sales_order_settlements USING btree (tenant_id);

CREATE INDEX sales_order_settlement_deductions_settlement_idx ON public.sales_order_settlement_deductions USING btree (settlement_id);

CREATE INDEX sales_order_settlement_deductions_tenant_id_idx ON public.sales_order_settlement_deductions USING btree (tenant_id);

CREATE INDEX purchase_returns_tenant_status_idx ON public.purchase_returns USING btree (tenant_id, status, created_at DESC);

CREATE INDEX purchase_returns_created_by_fk_idx ON public.purchase_returns USING btree (created_by);

CREATE INDEX purchase_returns_posted_by_fk_idx ON public.purchase_returns USING btree (posted_by);

CREATE INDEX purchase_returns_cancelled_by_fk_idx ON public.purchase_returns USING btree (cancelled_by);

CREATE INDEX purchase_return_items_header_idx ON public.purchase_return_items USING btree (tenant_id, purchase_return_id);

CREATE INDEX purchase_return_items_quarantine_idx ON public.purchase_return_items USING btree (tenant_id, quarantine_id);

CREATE INDEX purchase_return_items_header_fk_idx ON public.purchase_return_items USING btree (purchase_return_id);

CREATE INDEX purchase_return_items_quarantine_fk_idx ON public.purchase_return_items USING btree (quarantine_id);

CREATE INDEX purchase_return_items_lot_fk_idx ON public.purchase_return_items USING btree (lot_id);

CREATE INDEX inventory_lot_quarantines_lot_idx ON public.inventory_lot_quarantines USING btree (tenant_id, lot_id, status);

CREATE INDEX inventory_lot_quarantines_lot_fk_idx ON public.inventory_lot_quarantines USING btree (lot_id);

CREATE INDEX inventory_lot_quarantines_created_by_fk_idx ON public.inventory_lot_quarantines USING btree (created_by);

CREATE INDEX inventory_lot_quarantines_closed_by_fk_idx ON public.inventory_lot_quarantines USING btree (closed_by);

CREATE INDEX purchase_return_supplier_credits_supplier_status_idx ON public.purchase_return_supplier_credits USING btree (tenant_id, supplier_id, status);

CREATE INDEX purchase_return_supplier_credits_return_idx ON public.purchase_return_supplier_credits USING btree (tenant_id, purchase_return_id);

CREATE INDEX purchase_receipt_credit_allocations_credit_idx ON public.purchase_receipt_credit_allocations USING btree (tenant_id, supplier_credit_id);

CREATE INDEX purchase_receipt_credit_allocations_active_credit_idx ON public.purchase_receipt_credit_allocations USING btree (tenant_id, supplier_credit_id) WHERE (is_reversed = false);

CREATE INDEX inventory_lot_quarantine_documents_tenant_case_idx ON public.inventory_lot_quarantine_documents USING btree (tenant_id, quarantine_id, created_at DESC);

CREATE INDEX inventory_lot_quarantine_documents_quarantine_id_idx ON public.inventory_lot_quarantine_documents USING btree (quarantine_id);

CREATE INDEX expense_payment_evidence_payment_idx ON public.expense_payment_evidence USING btree (tenant_id, expense_payment_id);

CREATE INDEX supplier_bank_accounts_supplier_idx ON public.supplier_bank_accounts USING btree (tenant_id, supplier_id, is_active);

CREATE UNIQUE INDEX supplier_bank_accounts_one_primary_idx ON public.supplier_bank_accounts USING btree (tenant_id, supplier_id) WHERE ((is_primary = true) AND (is_active = true));

CREATE INDEX expense_items_expense_idx ON public.expense_items USING btree (tenant_id, expense_id, line_number);

CREATE INDEX expense_items_category_idx ON public.expense_items USING btree (tenant_id, expense_category_id);

CREATE INDEX sales_order_receipts_tenant_order_time_idx ON public.sales_order_receipts USING btree (tenant_id, sales_order_id, received_at DESC);

CREATE INDEX sales_order_receipts_tenant_time_idx ON public.sales_order_receipts USING btree (tenant_id, received_at DESC);

CREATE INDEX finance_cash_ledger_tenant_time_idx ON public.finance_cash_ledger USING btree (tenant_id, transaction_at, created_at);

CREATE UNIQUE INDEX finance_cash_ledger_source_uidx ON public.finance_cash_ledger USING btree (tenant_id, source_type, source_id) WHERE (source_id IS NOT NULL);

CREATE UNIQUE INDEX finance_cash_ledger_one_opening_uidx ON public.finance_cash_ledger USING btree (tenant_id) WHERE (entry_type = 'opening_balance'::text);

CREATE INDEX finance_cash_ledger_created_by_idx ON public.finance_cash_ledger USING btree (created_by);

CREATE INDEX expense_payments_expense_date_idx ON public.expense_payments USING btree (tenant_id, expense_id, payment_date DESC, created_at DESC);

CREATE INDEX expense_payments_project_date_idx ON public.expense_payments USING btree (tenant_id, cashier_project_id, payment_date DESC);

CREATE UNIQUE INDEX expense_payments_tenant_id_id_uidx ON public.expense_payments USING btree (tenant_id, id);

CREATE INDEX expense_payments_tenant_fund_request_status_idx ON public.expense_payments USING btree (tenant_id, fund_request_id, status) WHERE (fund_request_id IS NOT NULL);

CREATE INDEX expense_payments_fund_request_id_idx ON public.expense_payments USING btree (fund_request_id);

CREATE INDEX notifications_recipient_created_idx ON public.notifications USING btree (tenant_id, recipient_user_id, created_at DESC);

CREATE INDEX notifications_unread_idx ON public.notifications USING btree (tenant_id, recipient_user_id, created_at DESC) WHERE (read_at IS NULL);

CREATE INDEX notification_push_user_active_idx ON public.notification_push_subscriptions USING btree (tenant_id, user_id) WHERE (revoked_at IS NULL);

ALTER TABLE public."expense_payment_documents" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."sales_invoice_deduction_components" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."sales_order_settlements" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."sales_order_settlement_deductions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."purchase_returns" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."purchase_return_items" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."inventory_lot_quarantines" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."purchase_return_supplier_credits" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."purchase_receipt_credit_allocations" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."inventory_lot_quarantine_documents" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."ap_schema_versions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."expense_payment_evidence" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."supplier_bank_accounts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."expense_items" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."sales_order_receipts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."finance_cash_ledger" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."expense_payments" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."notifications" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."notification_preferences" ENABLE ROW LEVEL SECURITY;

ALTER TABLE public."notification_push_subscriptions" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "expense_payment_documents_tenant_member_select" ON public."expense_payment_documents" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = expense_payment_documents.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "expense_payment_documents_tenant_member_insert" ON public."expense_payment_documents" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = expense_payment_documents.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "expense_payment_documents_tenant_member_update" ON public."expense_payment_documents" AS PERMISSIVE FOR UPDATE TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = expense_payment_documents.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "expense_payment_documents_tenant_member_delete" ON public."expense_payment_documents" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = expense_payment_documents.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_invoice_deduction_components_tenant_member_select" ON public."sales_invoice_deduction_components" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_invoice_deduction_components.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_invoice_deduction_components_tenant_member_insert" ON public."sales_invoice_deduction_components" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_invoice_deduction_components.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_invoice_deduction_components_tenant_member_update" ON public."sales_invoice_deduction_components" AS PERMISSIVE FOR UPDATE TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_invoice_deduction_components.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_invoice_deduction_components_tenant_member_delete" ON public."sales_invoice_deduction_components" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_invoice_deduction_components.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_order_settlement_deductions_tenant_member_select" ON public."sales_order_settlement_deductions" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlement_deductions.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_order_settlement_deductions_tenant_member_insert" ON public."sales_order_settlement_deductions" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlement_deductions.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_order_settlement_deductions_tenant_member_update" ON public."sales_order_settlement_deductions" AS PERMISSIVE FOR UPDATE TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlement_deductions.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_order_settlement_deductions_tenant_member_delete" ON public."sales_order_settlement_deductions" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlement_deductions.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_order_settlements_tenant_member_select" ON public."sales_order_settlements" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlements.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_order_settlements_tenant_member_insert" ON public."sales_order_settlements" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlements.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_order_settlements_tenant_member_update" ON public."sales_order_settlements" AS PERMISSIVE FOR UPDATE TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlements.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "sales_order_settlements_tenant_member_delete" ON public."sales_order_settlements" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlements.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));

CREATE POLICY "notifications_read_own_active_tenant" ON public."notifications" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((recipient_user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants t ON ((t.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = notifications.tenant_id) AND (m.is_active = true) AND (t.status = 'active'::text))))));

CREATE POLICY "notification_preferences_read_own_active_tenant" ON public."notification_preferences" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants t ON ((t.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = notification_preferences.tenant_id) AND (m.is_active = true) AND (t.status = 'active'::text))))));

CREATE POLICY "notification_push_read_own_active" ON public."notification_push_subscriptions" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants t ON ((t.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = notification_push_subscriptions.tenant_id) AND (m.is_active = true) AND (t.status = 'active'::text))))));
