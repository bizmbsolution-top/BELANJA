-- BELANJA Production DB reconciliation preflight
-- READ ONLY. One result row with schema/function/security inventory. No writes.

select jsonb_build_object(
  'database', jsonb_build_object(
    'name', current_database(),
    'checked_at', now(),
    'postgres_version', current_setting('server_version')
  ),
  'tables', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'table', r.table_name,
      'exists', t.table_name is not null,
      'columns', coalesce((
        select jsonb_agg(c.column_name order by c.ordinal_position)
        from information_schema.columns c
        where c.table_schema='public' and c.table_name=r.table_name
      ), '[]'::jsonb)
    ) order by r.table_name), '[]'::jsonb)
    from (values
      ('purchase_requests'),('purchase_receipts'),('purchase_payment_requests'),
      ('purchase_down_payment_requests'),('purchase_down_payment_documents'),
      ('supplier_receivables'),('supplier_receivable_allocations'),
      ('purchase_return_supplier_credits'),('supplier_refund_receipts'),
      ('project_cash_ledger'),('sales_invoice_deduction_components'),
      ('customer_tax_components'),('supplier_tax_components'),('sales_orders'),
      ('sales_order_tax_lines'),('purchase_payment_tax_lines'),
      ('sales_order_receipt_drafts')
    ) r(table_name)
    left join information_schema.tables t
      on t.table_schema='public' and t.table_name=r.table_name
  ),
  'constraints', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'table', c.relname, 'name', con.conname,
      'definition', pg_get_constraintdef(con.oid)
    ) order by c.relname, con.conname), '[]'::jsonb)
    from pg_constraint con
    join pg_class c on c.oid=con.conrelid
    join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname in (
      'purchase_requests','purchase_receipts','purchase_payment_requests',
      'project_cash_ledger','sales_invoice_deduction_components',
      'sales_orders','audit_logs','purchase_return_supplier_credits'
    )
  ),
  'functions', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'name', p.proname,
      'arguments', pg_get_function_identity_arguments(p.oid),
      'returns', pg_get_function_result(p.oid),
      'security_definer', p.prosecdef,
      'settings', p.proconfig
    ) order by p.proname, pg_get_function_identity_arguments(p.oid)), '[]'::jsonb)
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and (
      p.proname ilike '%purchase%down%payment%'
      or p.proname ilike '%supplier%receivable%'
      or p.proname ilike '%supplier%refund%'
      or p.proname ilike '%purchase%request%draft%'
      or p.proname ilike '%finalize%sales%order%'
      or p.proname ilike '%pay%purchase%payment%'
      or p.proname ilike '%purchase%receipt%draft%'
    )
  ),
  'rls', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'table', t.tablename,
      'enabled', c.relrowsecurity,
      'policies', coalesce((
        select jsonb_agg(jsonb_build_object('name',p.policyname,'command',p.cmd) order by p.policyname)
        from pg_policies p where p.schemaname='public' and p.tablename=t.tablename
      ), '[]'::jsonb)
    ) order by t.tablename), '[]'::jsonb)
    from pg_tables t
    join pg_class c on c.relname=t.tablename
    join pg_namespace n on n.oid=c.relnamespace and n.nspname=t.schemaname
    where t.schemaname='public' and t.tablename in (
      'purchase_down_payment_requests','purchase_down_payment_documents',
      'supplier_receivables','supplier_receivable_allocations',
      'supplier_refund_receipts','sales_order_tax_lines',
      'purchase_payment_tax_lines','sales_order_receipt_drafts'
    )
  ),
  'purchase_statuses', (
    select coalesce(jsonb_object_agg(status,row_count),'{}'::jsonb)
    from (select status,count(*) row_count from public.purchase_requests group by status) s
  ),
  'project_cash_ledger_columns', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'column',column_name,'type',data_type,'nullable',is_nullable
    ) order by ordinal_position),'[]'::jsonb)
    from information_schema.columns
    where table_schema='public' and table_name='project_cash_ledger'
  )
) as preflight_inventory;
