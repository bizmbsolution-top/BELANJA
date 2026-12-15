-- Finance rejection workflow for expense vouchers.
-- Adds a terminal rejection state with immutable reason/actor/time metadata.

alter table public.expenses
  add column if not exists rejection_reason text,
  add column if not exists rejected_at timestamptz,
  add column if not exists rejected_by uuid references auth.users(id) on delete set null;

alter table public.expenses
  drop constraint if exists expenses_status_check;
alter table public.expenses
  add constraint expenses_status_check
  check (status = any (array['Aktif','Draft','Menunggu Pembayaran','Dibayar','Dibatalkan','Ditolak','Partial']::text[]));

alter table public.expenses
  drop constraint if exists expenses_paid_fields_check;
alter table public.expenses
  add constraint expenses_paid_fields_check
  check (
    (
      ap_version = 1
      and (
        (status = 'Dibayar' and paid_amount = amount and paid_at is not null and paid_by is not null and paid_method = any (array['Tunai','Transfer']::text[]))
        or
        (status <> 'Dibayar' and paid_amount is null and paid_at is null and paid_by is null and paid_method is null)
      )
    )
    or
    (
      ap_version = 2
      and (
        (status = 'Dibayar' and paid_amount = amount and paid_at is not null and paid_by is not null and paid_method = any (array['Tunai','Transfer','Campuran']::text[]))
        or
        (status = any (array['Draft','Menunggu Pembayaran','Partial','Dibatalkan','Ditolak']::text[]) and paid_amount is null and paid_at is null and paid_by is null and paid_method is null)
      )
    )
  );

alter table public.expenses
  drop constraint if exists expenses_rejection_fields_check;
alter table public.expenses
  add constraint expenses_rejection_fields_check
  check (
    (status = 'Ditolak'
      and rejected_at is not null
      and rejection_reason is not null
      and length(btrim(rejection_reason)) > 0)
    or
    (status <> 'Ditolak'
      and rejected_at is null
      and rejection_reason is null)
  );

create or replace function public.reject_expense_with_audit(
  p_expense_id uuid,
  p_actor_user_id uuid,
  p_tenant_id uuid,
  p_reason text
)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, public
as $function$
declare
  v_row public.expenses%rowtype;
  v_reason text;
begin
  v_reason := btrim(coalesce(p_reason, ''));
  if length(v_reason) < 1 or length(v_reason) > 1000 then
    raise exception 'Rejection reason must contain 1 to 1000 characters';
  end if;

  select *
    into v_row
    from public.expenses
   where id = p_expense_id
     and tenant_id = p_tenant_id
   for update;

  if not found or v_row.status <> 'Menunggu Pembayaran' then
    raise exception 'Expense is not awaiting cashier decision';
  end if;

  update public.expenses
     set status = 'Ditolak',
         rejection_reason = v_reason,
         rejected_at = now(),
         rejected_by = p_actor_user_id,
         updated_at = now(),
         updated_by = p_actor_user_id
   where id = p_expense_id
     and tenant_id = p_tenant_id;

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
  ) values (
    p_tenant_id, p_actor_user_id, 'expense.rejected', 'expense', p_expense_id::text,
    jsonb_build_object(
      'code', v_row.code,
      'status', v_row.status,
      'amount', v_row.amount,
      'created_by', v_row.created_by
    ),
    jsonb_build_object(
      'code', v_row.code,
      'status', 'Ditolak',
      'reason', v_reason,
      'rejected_at', now(),
      'rejected_by', p_actor_user_id
    )
  );
end;
$function$;

revoke execute on function public.reject_expense_with_audit(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.reject_expense_with_audit(uuid, uuid, uuid, text) to service_role;
