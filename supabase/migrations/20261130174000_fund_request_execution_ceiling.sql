-- Allow actual Fund Request execution to be lower than the requested ceiling.
-- This migration is intentionally staged in the release branch; do not apply to production without approval.
CREATE OR REPLACE FUNCTION public.execute_fund_request_with_audit(
  p_fund_request_id uuid,
  p_actor_user_id uuid,
  p_executed_amount numeric,
  p_payment_method text,
  p_execution_note text DEFAULT NULL::text
)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_request public.fund_requests%rowtype;
  v_project_name text;
begin
  select * into v_request
  from public.fund_requests
  where id = p_fund_request_id
  for update;

  if not found then
    raise exception 'Fund request not found';
  end if;
  if v_request.status <> 'Menunggu Eksekusi' then
    raise exception 'Fund request already executed';
  end if;
  if p_executed_amount is null or p_executed_amount <= 0 then
    raise exception 'Executed amount must be greater than zero';
  end if;
  if p_executed_amount > v_request.request_amount then
    raise exception 'Executed amount cannot exceed requested amount';
  end if;
  if p_payment_method not in ('Tunai', 'Transfer') then
    raise exception 'Invalid payment method';
  end if;
  if length(coalesce(p_execution_note, '')) > 500 then
    raise exception 'Execution note too long';
  end if;

  select name into v_project_name
  from public.projects
  where id = v_request.project_id;

  update public.fund_requests
  set status = 'Selesai',
      executed_amount = p_executed_amount,
      payment_method = p_payment_method,
      execution_note = nullif(btrim(p_execution_note), ''),
      executed_at = now(),
      executed_by = p_actor_user_id,
      updated_at = now()
  where id = p_fund_request_id;

  insert into public.project_cash_ledger(
    project_id, fund_request_id, amount, description, created_by
  )
  values (
    v_request.project_id,
    p_fund_request_id,
    p_executed_amount,
    'Penambahan saldo dari ' || v_request.code,
    p_actor_user_id
  );

  insert into public.audit_logs(
    actor_user_id, action, entity_type, entity_id, before_data, after_data
  )
  values (
    p_actor_user_id,
    'fund_request.executed',
    'fund_request',
    p_fund_request_id::text,
    jsonb_build_object(
      'status', v_request.status,
      'request_amount', v_request.request_amount
    ),
    jsonb_build_object(
      'code', v_request.code,
      'project_id', v_request.project_id,
      'project_name', v_project_name,
      'request_amount', v_request.request_amount,
      'executed_amount', p_executed_amount,
      'payment_method', p_payment_method,
      'execution_note', nullif(btrim(p_execution_note), ''),
      'executed_at', now()
    )
  );
end;
$function$;
