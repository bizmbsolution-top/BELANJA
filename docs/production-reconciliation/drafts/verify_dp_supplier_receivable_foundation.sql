-- Post-migration structural assertions for the Production DP/receivable foundation draft.
-- Run only against a disposable rehearsal database after the draft is applied.
-- Read-only: raises an exception if a required invariant is absent.

do $assert$
declare
  v_def text;
  v_rls boolean;
begin
  if to_regclass('public.purchase_down_payment_requests') is null
     or to_regclass('public.purchase_down_payment_documents') is null
     or to_regclass('public.supplier_receivables') is null
     or to_regclass('public.supplier_receivable_allocations') is null then
    raise exception 'Missing one or more DP/receivable foundation tables';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='supplier_receivables'
      and column_name='source_return_credit_id'
  ) then
    raise exception 'Return refund source column is missing';
  end if;

  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid='public.supplier_receivables'::regclass
    and conname='supplier_receivables_source_exactly_one_check';
  if v_def is null
     or position('source_down_payment_id' in v_def)=0
     or position('source_receipt_id' in v_def)=0
     or position('source_return_credit_id' in v_def)=0 then
    raise exception 'Supplier receivable exactly-one-source constraint is missing or incomplete';
  end if;

  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid='public.supplier_receivables'::regclass
    and conname='supplier_receivables_decision_fields_check';
  if v_def is null
     or position('Habis Digunakan' in v_def)=0
     or position('Disetujui' in v_def)=0
     or position('Ditolak' in v_def)=0 then
    raise exception 'Supplier receivable decision/status constraint is missing or incomplete';
  end if;

  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid='public.project_cash_ledger'::regclass
    and conname='project_cash_ledger_source_check';
  if v_def is null or position('purchase_down_payment_id' in v_def)=0 then
    raise exception 'Project cash ledger DP source is not included in the one-source check';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid='public.project_cash_ledger'::regclass
      and conname='project_cash_ledger_down_payment_tenant_fk'
  ) then
    raise exception 'Project cash ledger DP tenant FK is missing';
  end if;

  foreach v_def in array array[
    'purchase_down_payment_requests',
    'purchase_down_payment_documents',
    'supplier_receivables',
    'supplier_receivable_allocations'
  ] loop
    select c.relrowsecurity into v_rls
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname=v_def;
    if coalesce(v_rls,false)=false then
      raise exception 'RLS is not enabled on public.%',v_def;
    end if;
    if exists (
      select 1 from information_schema.role_table_grants
      where table_schema='public' and table_name=v_def
        and grantee in ('anon','authenticated')
        and privilege_type in ('SELECT','INSERT','UPDATE','DELETE')
    ) then
      raise exception 'Browser role has direct table grants on public.%',v_def;
    end if;
  end loop;

  if not exists (
    select 1 from storage.buckets
    where id='purchase-down-payment-evidence'
      and public=false
      and file_size_limit=10485760
      and allowed_mime_types @> array['application/pdf','image/jpeg','image/png']::text[]
  ) then
    raise exception 'Private DP evidence bucket is missing or misconfigured';
  end if;

  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid='public.audit_logs'::regclass and conname='audit_logs_action_check';
  if v_def is null
     or position('purchase_down_payment.requested' in v_def)=0
     or position('supplier_receivable.allocated' in v_def)=0 then
    raise exception 'DP/supplier receivable audit actions are missing';
  end if;

  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid='public.audit_logs'::regclass and conname='audit_logs_entity_type_check';
  if v_def is null
     or position('purchase_down_payment_request' in v_def)=0
     or position('supplier_receivable_allocation' in v_def)=0 then
    raise exception 'DP/supplier receivable audit entities are missing';
  end if;
end;
$assert$;

select jsonb_build_object(
  'result','passed',
  'checked_at',now(),
  'tables',array[
    'purchase_down_payment_requests',
    'purchase_down_payment_documents',
    'supplier_receivables',
    'supplier_receivable_allocations'
  ],
  'cash_ledger_dp_source',true,
  'return_refund_source',true,
  'rls_and_browser_grants',true,
  'private_evidence_bucket',true,
  'audit_allow_lists',true
) as foundation_assertion_result;
