-- BELANJA: Purchase Down Payment transactional RPCs
-- Staging-first. This migration is authored for review and has NOT been applied.
-- Application server actions must perform role, active-tenant, permission and scope checks
-- before invoking these service-role RPCs.

begin;

create or replace function public.create_purchase_down_payment_request_with_audit(
  p_purchase_request_id uuid,
  p_amount numeric,
  p_actor_user_id uuid,
  p_expected_delivery_date date,
  p_request_note text default null
) returns uuid
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_po public.purchase_requests%rowtype;
  v_dp_id uuid;
  v_receipt_exists boolean;
begin
  if p_actor_user_id is null or p_amount is null or p_amount <= 0 or p_expected_delivery_date is null then
    raise exception 'Permintaan DP tidak valid';
  end if;

  select * into v_po
  from public.purchase_requests
  where id = p_purchase_request_id
  for update;

  if not found or v_po.status <> 'Menunggu Barang' then
    raise exception 'PO tidak tersedia untuk permintaan DP';
  end if;

  if round(p_amount, 2) > round(v_po.estimated_weight_kg * v_po.price_per_kg, 2) then
    raise exception 'Nilai DP tidak boleh melebihi estimasi nilai PO';
  end if;

  select exists (
    select 1 from public.purchase_receipts r
    where r.tenant_id = v_po.tenant_id
      and r.purchase_request_id = v_po.id
  ) into v_receipt_exists;

  if v_receipt_exists then
    raise exception 'DP hanya dapat diminta sebelum penerimaan barang';
  end if;

  if exists (
    select 1 from public.purchase_down_payment_requests d
    where d.tenant_id = v_po.tenant_id
      and d.purchase_request_id = v_po.id
  ) then
    raise exception 'PO ini sudah memiliki riwayat permintaan DP';
  end if;

  insert into public.purchase_down_payment_requests (
    tenant_id, purchase_request_id, project_id, supplier_id, code,
    amount, request_note, requested_by, updated_by
  ) values (
    v_po.tenant_id, v_po.id, v_po.project_id, v_po.supplier_id,
    'DP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)),
    round(p_amount, 2), nullif(left(btrim(coalesce(p_request_note, '')), 1000), ''),
    p_actor_user_id, p_actor_user_id
  ) returning id into v_dp_id;

  update public.purchase_requests
  set expected_delivery_date = p_expected_delivery_date,
      updated_at = now(), updated_by = p_actor_user_id
  where tenant_id = v_po.tenant_id and id = v_po.id;

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, after_data
  ) values (
    v_po.tenant_id, p_actor_user_id, 'purchase_down_payment.requested',
    'purchase_down_payment_request', v_dp_id::text,
    jsonb_build_object('purchase_request_id', v_po.id, 'amount', round(p_amount, 2), 'supplier_id', v_po.supplier_id, 'expected_delivery_date', p_expected_delivery_date)
  );

  return v_dp_id;
end;
$function$;

create or replace function public.reject_purchase_down_payment_with_audit(
  p_down_payment_id uuid,
  p_actor_user_id uuid,
  p_rejection_reason text
) returns void
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_dp public.purchase_down_payment_requests%rowtype;
  v_po public.purchase_requests%rowtype;
  v_reason text := left(btrim(coalesce(p_rejection_reason, '')), 1000);
begin
  if p_actor_user_id is null or length(v_reason) < 3 then
    raise exception 'Alasan penolakan wajib diisi';
  end if;

  select * into v_dp
  from public.purchase_down_payment_requests
  where id = p_down_payment_id
  for update;

  if not found or v_dp.status <> 'Menunggu Persetujuan' then
    raise exception 'Permintaan DP tidak lagi menunggu persetujuan';
  end if;

  select * into v_po
  from public.purchase_requests
  where tenant_id = v_dp.tenant_id and id = v_dp.purchase_request_id
  for update;

  if not found or v_po.status <> 'Menunggu Barang' then
    raise exception 'PO tidak dapat dibatalkan';
  end if;

  if exists (
    select 1 from public.purchase_receipts r
    where r.tenant_id = v_dp.tenant_id and r.purchase_request_id = v_po.id
  ) then
    raise exception 'PO sudah memiliki penerimaan barang';
  end if;

  update public.purchase_down_payment_requests
  set status = 'Ditolak', rejection_reason = v_reason,
      reviewed_at = now(), reviewed_by = p_actor_user_id, updated_at = now(), updated_by = p_actor_user_id
  where id = v_dp.id;

  update public.purchase_requests
  set status = 'Dibatalkan', cancelled_at = now(), cancelled_by = p_actor_user_id,
      cancellation_reason = 'Permintaan DP ditolak: ' || v_reason,
      updated_at = now(), updated_by = p_actor_user_id
  where tenant_id = v_dp.tenant_id and id = v_po.id;

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
  ) values
  (
    v_dp.tenant_id, p_actor_user_id, 'purchase_down_payment.rejected',
    'purchase_down_payment_request', v_dp.id::text,
    jsonb_build_object('status', v_dp.status),
    jsonb_build_object('status', 'Ditolak', 'reason', v_reason, 'purchase_request_id', v_po.id)
  ),
  (
    v_po.tenant_id, p_actor_user_id, 'purchase_request.cancelled_after_dp_rejection',
    'purchase_request', v_po.id::text,
    jsonb_build_object('status', v_po.status),
    jsonb_build_object('status', 'Dibatalkan', 'reason', v_reason, 'down_payment_id', v_dp.id)
  );
end;
$function$;

create or replace function public.pay_purchase_down_payment_with_audit(
  p_down_payment_id uuid,
  p_actor_user_id uuid
) returns void
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_dp public.purchase_down_payment_requests%rowtype;
  v_po public.purchase_requests%rowtype;
  v_balance numeric;
begin
  if p_actor_user_id is null then
    raise exception 'Aktor pembayaran tidak valid';
  end if;

  select * into v_dp
  from public.purchase_down_payment_requests
  where id = p_down_payment_id
  for update;

  if not found or v_dp.status <> 'Disetujui' then
    raise exception 'DP belum disetujui atau sudah diproses';
  end if;

  if exists (
    select 1 from public.supplier_receivables sr
    where sr.tenant_id = v_dp.tenant_id
      and sr.supplier_id = v_dp.supplier_id
      and sr.remaining_amount > 0
      and sr.status in ('Menunggu Konfirmasi Supplier', 'Ditolak')
  ) then
    raise exception 'Pembayaran diblokir: masih ada piutang supplier yang belum disetujui untuk pemotongan';
  end if;

  if not exists (
    select 1 from public.purchase_down_payment_documents d
    where d.tenant_id = v_dp.tenant_id and d.down_payment_id = v_dp.id
      and d.document_type = 'payment_proof'
  ) then
    raise exception 'Bukti transfer DP wajib diunggah sebelum pembayaran dicatat';
  end if;

  select * into v_po
  from public.purchase_requests
  where tenant_id = v_dp.tenant_id and id = v_dp.purchase_request_id
  for update;

  if not found or v_po.status <> 'Menunggu Barang'
     or v_po.project_id <> v_dp.project_id or v_po.supplier_id <> v_dp.supplier_id then
    raise exception 'PO tidak lagi memenuhi syarat untuk pembayaran DP';
  end if;

  if exists (
    select 1 from public.purchase_receipts r
    where r.tenant_id = v_dp.tenant_id and r.purchase_request_id = v_po.id
  ) then
    raise exception 'PO sudah memiliki penerimaan barang; pembayaran DP tidak dapat dilanjutkan';
  end if;

  perform 1 from public.projects
  where id = v_po.project_id and is_active
  for update;

  if not found then
    raise exception 'Proyek tidak aktif';
  end if;

  select coalesce(sum(amount), 0) into v_balance
  from public.project_cash_ledger
  where tenant_id = v_dp.tenant_id and project_id = v_po.project_id;

  if v_balance < v_dp.amount then
    raise exception 'Saldo kas proyek tidak mencukupi';
  end if;

  update public.purchase_down_payment_requests
  set status = 'Lunas', paid_amount = amount, paid_at = now(),
      paid_by = p_actor_user_id, reviewed_at = coalesce(reviewed_at, now()),
      reviewed_by = coalesce(reviewed_by, p_actor_user_id), updated_at = now(), updated_by = p_actor_user_id
  where tenant_id = v_dp.tenant_id and id = v_dp.id;

  insert into public.project_cash_ledger (
    tenant_id, project_id, purchase_down_payment_id, entry_type,
    amount, description, created_by
  ) values (
    v_dp.tenant_id, v_po.project_id, v_dp.id, 'debit',
    -v_dp.amount, 'Pembayaran DP Pembelian ' || v_po.code, p_actor_user_id
  );

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, after_data
  ) values (
    v_dp.tenant_id, p_actor_user_id, 'purchase_down_payment.paid',
    'purchase_down_payment_request', v_dp.id::text,
    jsonb_build_object('amount', v_dp.amount, 'project_id', v_po.project_id,
      'purchase_request_id', v_po.id, 'paid_at', now(),
      'project_balance_before', v_balance, 'project_balance_after', v_balance - v_dp.amount)
  );
end;
$function$;

create or replace function public.set_supplier_receivable_decision_with_audit(
  p_supplier_receivable_id uuid,
  p_actor_user_id uuid,
  p_accept_offset boolean,
  p_decision_note text default null
) returns void
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_receivable public.supplier_receivables%rowtype;
  v_new_status text;
begin
  if p_actor_user_id is null then
    raise exception 'Aktor keputusan tidak valid';
  end if;

  select * into v_receivable
  from public.supplier_receivables
  where id = p_supplier_receivable_id
  for update;

  if not found or v_receivable.status <> 'Menunggu Konfirmasi Supplier'
     or v_receivable.remaining_amount <= 0 then
    raise exception 'Piutang supplier tidak menunggu keputusan';
  end if;

  v_new_status := case when p_accept_offset then 'Disetujui' else 'Ditolak' end;

  update public.supplier_receivables
  set status = v_new_status,
      supplier_decision_note = nullif(left(btrim(coalesce(p_decision_note, '')), 1000), ''),
      decided_at = now(), decided_by = p_actor_user_id,
      updated_at = now(), updated_by = p_actor_user_id
  where tenant_id = v_receivable.tenant_id and id = v_receivable.id;

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
  ) values (
    v_receivable.tenant_id, p_actor_user_id, 'supplier_receivable.decision_recorded',
    'supplier_receivable', v_receivable.id::text,
    jsonb_build_object('status', v_receivable.status, 'remaining_amount', v_receivable.remaining_amount),
    jsonb_build_object('status', v_new_status, 'accept_offset', p_accept_offset,
      'decision_note', p_decision_note, 'supplier_id', v_receivable.supplier_id)
  );
end;
$function$;


create or replace function public.approve_purchase_down_payment_with_audit(
  p_down_payment_id uuid,
  p_actor_user_id uuid
) returns void
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_dp public.purchase_down_payment_requests%rowtype;
  v_po public.purchase_requests%rowtype;
begin
  if p_actor_user_id is null then
    raise exception 'Aktor persetujuan tidak valid';
  end if;

  select * into v_dp
  from public.purchase_down_payment_requests
  where id = p_down_payment_id
  for update;

  if not found or v_dp.status <> 'Menunggu Persetujuan' then
    raise exception 'Permintaan DP tidak lagi menunggu persetujuan';
  end if;

  select * into v_po
  from public.purchase_requests
  where tenant_id = v_dp.tenant_id and id = v_dp.purchase_request_id
  for update;

  if not found or v_po.status <> 'Menunggu Barang'
     or v_po.project_id <> v_dp.project_id or v_po.supplier_id <> v_dp.supplier_id then
    raise exception 'PO tidak lagi memenuhi syarat untuk DP';
  end if;

  if exists (
    select 1 from public.purchase_receipts r
    where r.tenant_id = v_dp.tenant_id and r.purchase_request_id = v_po.id
  ) then
    raise exception 'PO sudah memiliki penerimaan barang';
  end if;

  if not exists (
    select 1 from public.purchase_down_payment_documents d
    where d.tenant_id = v_dp.tenant_id and d.down_payment_id = v_dp.id
      and d.document_type = 'request_support'
  ) then
    raise exception 'Dokumen pendukung permintaan DP wajib tersedia sebelum persetujuan';
  end if;

  update public.purchase_down_payment_requests
  set status = 'Disetujui', reviewed_at = now(),
      reviewed_by = p_actor_user_id, updated_at = now(), updated_by = p_actor_user_id
  where tenant_id = v_dp.tenant_id and id = v_dp.id;

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
  ) values (
    v_dp.tenant_id, p_actor_user_id, 'purchase_down_payment.approved',
    'purchase_down_payment_request', v_dp.id::text,
    jsonb_build_object('status', v_dp.status),
    jsonb_build_object('status', 'Disetujui', 'amount', v_dp.amount, 'purchase_request_id', v_po.id)
  );
end;
$function$;


-- These RPCs are invoked only by authenticated server actions using the service role.
-- Do not expose direct execution to browser roles.
revoke all on function public.create_purchase_down_payment_request_with_audit(uuid,numeric,uuid,date,text) from public, anon, authenticated;
revoke all on function public.approve_purchase_down_payment_with_audit(uuid,uuid) from public, anon, authenticated;
revoke all on function public.reject_purchase_down_payment_with_audit(uuid,uuid,text) from public, anon, authenticated;
revoke all on function public.pay_purchase_down_payment_with_audit(uuid,uuid) from public, anon, authenticated;
revoke all on function public.set_supplier_receivable_decision_with_audit(uuid,uuid,boolean,text) from public, anon, authenticated;
grant execute on function public.create_purchase_down_payment_request_with_audit(uuid,numeric,uuid,date,text) to service_role;
grant execute on function public.approve_purchase_down_payment_with_audit(uuid,uuid) to service_role;
grant execute on function public.reject_purchase_down_payment_with_audit(uuid,uuid,text) to service_role;
grant execute on function public.pay_purchase_down_payment_with_audit(uuid,uuid) to service_role;
grant execute on function public.set_supplier_receivable_decision_with_audit(uuid,uuid,boolean,text) to service_role;

commit;
