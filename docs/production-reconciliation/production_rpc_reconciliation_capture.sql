-- BELANJA Production RPC reconciliation capture
-- READ ONLY. Run against Production before authoring/replacing transaction RPCs.
-- This captures exact live function definitions, arguments, grants, dependent objects,
-- table columns, and audit/source constraints. It performs no DDL or data writes.

select jsonb_build_object(
  'checked_at', now(),
  'functions', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'signature', p.oid::regprocedure::text,
      'definition', pg_get_functiondef(p.oid),
      'owner', pg_get_userbyid(p.proowner),
      'security_definer', p.prosecdef,
      'config', p.proconfig,
      'acl', coalesce(p.proacl::text, 'default')
    ) order by p.oid::regprocedure::text), '[]'::jsonb)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'complete_purchase_receipt_with_supplier_credit_and_split_with_a',
        'pay_purchase_payment_with_audit',
        'create_purchase_receipt_draft_with_audit',
        'create_purchase_down_payment_request_with_audit',
        'approve_purchase_down_payment_with_audit',
        'reject_purchase_down_payment_with_audit',
        'pay_purchase_down_payment_with_audit',
        'set_supplier_receivable_decision_with_audit',
        'record_supplier_refund_receipt_with_audit'
      )
  ),
  'table_columns', (
    select coalesce(jsonb_object_agg(t.table_name, t.columns), '{}'::jsonb)
    from (
      select c.table_name,
        jsonb_agg(jsonb_build_object(
          'name', c.column_name,
          'type', c.data_type,
          'udt', c.udt_name,
          'nullable', c.is_nullable,
          'default', c.column_default
        ) order by c.ordinal_position) as columns
      from information_schema.columns c
      where c.table_schema = 'public'
        and c.table_name in (
          'purchase_requests',
          'purchase_receipts',
          'purchase_payment_requests',
          'purchase_return_supplier_credits',
          'project_cash_ledger',
          'audit_logs'
        )
      group by c.table_name
    ) t
  ),
  'constraints', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'table', c.conrelid::regclass::text,
      'name', c.conname,
      'type', c.contype,
      'definition', pg_get_constraintdef(c.oid)
    ) order by c.conrelid::regclass::text, c.conname), '[]'::jsonb)
    from pg_constraint c
    where c.conrelid in (
      'public.purchase_requests'::regclass,
      'public.purchase_receipts'::regclass,
      'public.purchase_payment_requests'::regclass,
      'public.purchase_return_supplier_credits'::regclass,
      'public.project_cash_ledger'::regclass,
      'public.audit_logs'::regclass
    )
  )
) as rpc_reconciliation_capture;
