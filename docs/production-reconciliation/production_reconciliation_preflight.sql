-- BELANJA Production DB reconciliation preflight
-- READ ONLY. Run against Production only for inventory. Does not modify data/schema.

select current_database() as database_name, now() as checked_at,
       current_setting('server_version') as postgres_version;

-- Required tables and observed columns.
with required(table_name) as (
  values
    ('purchase_requests'),
    ('purchase_receipts'),
    ('purchase_payment_requests'),
    ('purchase_down_payment_requests'),
    ('purchase_down_payment_documents'),
    ('supplier_receivables'),
    ('supplier_receivable_allocations'),
    ('purchase_return_supplier_credits'),
    ('supplier_refund_receipts'),
    ('project_cash_ledger'),
    ('sales_invoice_deduction_components'),
    ('customer_tax_components'),
    ('supplier_tax_components'),
    ('sales_orders'),
    ('sales_order_tax_lines'),
    ('purchase_payment_tax_lines'),
    ('sales_order_receipt_drafts')
)
select r.table_name,
       (t.table_name is not null) as table_exists,
       coalesce(string_agg(c.column_name, ', ' order by c.ordinal_position), '') as columns
from required r
left join information_schema.tables t
  on t.table_schema = 'public' and t.table_name = r.table_name
left join information_schema.columns c
  on c.table_schema = 'public' and c.table_name = r.table_name
group by r.table_name, t.table_name
order by r.table_name;

-- Constraints on critical existing tables.
select c.relname as table_name, con.conname, pg_get_constraintdef(con.oid) as definition
from pg_constraint con
join pg_class c on c.oid = con.conrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'purchase_requests','purchase_receipts','purchase_payment_requests',
    'project_cash_ledger','sales_invoice_deduction_components',
    'sales_orders','audit_logs','purchase_return_supplier_credits'
  )
order by c.relname, con.conname;

-- Relevant RPC signatures (do not replace a function based on name alone).
select p.proname, pg_get_function_identity_arguments(p.oid) as arguments,
       pg_get_function_result(p.oid) as return_type,
       p.prosecdef as security_definer,
       p.proconfig as function_settings
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and (
    p.proname ilike '%purchase%down%payment%'
    or p.proname ilike '%supplier%receivable%'
    or p.proname ilike '%supplier%refund%'
    or p.proname ilike '%purchase%request%draft%'
    or p.proname ilike '%finalize%sales%order%'
    or p.proname ilike '%pay%purchase%payment%'
    or p.proname ilike '%purchase%receipt%draft%'
  )
order by p.proname, arguments;

-- RLS state and policies for feature tables.
select t.tablename, c.relrowsecurity as rls_enabled,
       coalesce(string_agg(p.policyname || ' [' || p.cmd || ']', '; ' order by p.policyname), '') as policies
from pg_tables t
join pg_class c on c.relname = t.tablename
join pg_namespace n on n.oid = c.relnamespace and n.nspname = t.schemaname
left join pg_policies p on p.schemaname = t.schemaname and p.tablename = t.tablename
where t.schemaname = 'public'
  and t.tablename in (
    'purchase_down_payment_requests','purchase_down_payment_documents',
    'supplier_receivables','supplier_receivable_allocations',
    'supplier_refund_receipts','sales_order_tax_lines',
    'purchase_payment_tax_lines','sales_order_receipt_drafts'
  )
group by t.tablename, c.relrowsecurity
order by t.tablename;

-- Existing purchase status distribution: helps identify draft-workflow compatibility.
select status, count(*) as row_count
from public.purchase_requests
group by status
order by status;

-- Existing ledger source columns and source check constraints.
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'project_cash_ledger'
order by ordinal_position;

select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.project_cash_ledger'::regclass
order by conname;
