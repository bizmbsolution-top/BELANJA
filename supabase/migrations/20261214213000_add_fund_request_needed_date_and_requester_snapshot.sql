begin;

-- Business date for the cashier fund request, separate from requested_at.
-- Existing records intentionally remain NULL; do not backfill from timestamps.
alter table public.fund_requests
  add column if not exists needed_by date,
  add column if not exists requester_name text,
  add column if not exists requester_role text;

alter table public.fund_requests
  drop constraint if exists fund_requests_requester_role_check;
alter table public.fund_requests
  add constraint fund_requests_requester_role_check
  check (requester_role is null or requester_role in ('Cashier'));

create index if not exists fund_requests_needed_by_idx
  on public.fund_requests(tenant_id, needed_by)
  where needed_by is not null;

-- Keep the existing four-argument overload available for older deployments.
-- New application code uses this eight-argument overload.
create or replace function public.create_fund_request_with_audit(
  p_actor_user_id uuid,
  p_tenant_id uuid,
  p_project_id uuid,
  p_request_amount numeric,
  p_purpose text,
  p_needed_by date,
  p_requester_name text,
  p_requester_role text
)
returns uuid
language plpgsql
security invoker
set search_path=public,pg_temp
as $$
declare
  v_id uuid;
  v_code text;
  v_project_name text;
  v_roles text[];
begin
  if p_actor_user_id is null or p_tenant_id is null or p_project_id is null
     or p_request_amount is null or p_request_amount <= 0 then
    raise exception 'Invalid fund request';
  end if;
  if p_needed_by is null then raise exception 'Needed-by date is required'; end if;
  if length(btrim(coalesce(p_purpose,''))) not between 1 and 1000 then
    raise exception 'Invalid purpose';
  end if;
  if length(btrim(coalesce(p_requester_name,''))) not between 1 and 160 then
    raise exception 'Invalid requester name';
  end if;
  if p_requester_role <> 'Cashier' then raise exception 'Invalid requester role'; end if;

  select p.roles into v_roles
  from public.tenant_user_access_profiles p
  join public.tenant_memberships tm
    on tm.tenant_id=p.tenant_id and tm.user_id=p.user_id
  join public.tenants t on t.id=tm.tenant_id
  where p.tenant_id=p_tenant_id and p.user_id=p_actor_user_id
    and p.is_active=true and tm.is_active=true and t.status='active';
  if not coalesce('Cashier'=any(v_roles),false) then
    raise exception 'Actor is not an active Cashier';
  end if;

  select name into v_project_name
  from public.projects
  where id=p_project_id and tenant_id=p_tenant_id and is_active=true;
  if v_project_name is null then raise exception 'Project is not active'; end if;

  insert into public.fund_requests(
    project_id,request_amount,purpose,requested_by,needed_by,requester_name,requester_role
  )
  values(
    p_project_id,p_request_amount,btrim(p_purpose),p_actor_user_id,p_needed_by,
    btrim(p_requester_name),p_requester_role
  )
  returning id,code into v_id,v_code;

  insert into public.audit_logs(
    tenant_id,actor_user_id,action,entity_type,entity_id,after_data
  )
  values(
    p_tenant_id,p_actor_user_id,'fund_request.created','fund_request',v_id::text,
    jsonb_build_object(
      'code',v_code,
      'project_id',p_project_id,
      'project_name',v_project_name,
      'request_amount',p_request_amount,
      'purpose',btrim(p_purpose),
      'needed_by',p_needed_by,
      'requester_name',btrim(p_requester_name),
      'requester_role',p_requester_role
    )
  );

  return v_id;
end;
$$;

revoke all on function public.create_fund_request_with_audit(
  uuid,uuid,uuid,numeric,text,date,text,text
) from public,anon,authenticated;
grant execute on function public.create_fund_request_with_audit(
  uuid,uuid,uuid,numeric,text,date,text,text
) to service_role;

commit;
