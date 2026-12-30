-- Supplier refund cash receipts must increase the originating Project's cashier balance.
begin;

alter table public.project_cash_ledger
  add column supplier_refund_receipt_id uuid null;

alter table public.project_cash_ledger
  add constraint project_cash_ledger_supplier_refund_receipt_fk
  foreign key (tenant_id, supplier_refund_receipt_id)
  references public.supplier_refund_receipts(tenant_id, id) on delete restrict;

alter table public.project_cash_ledger
  drop constraint project_cash_ledger_source_check;

alter table public.project_cash_ledger
  add constraint project_cash_ledger_source_check
  check (num_nonnulls(
    fund_request_id,
    expense_id,
    purchase_payment_request_id,
    expense_payment_id,
    purchase_down_payment_id,
    supplier_refund_receipt_id
  ) = 1);

create index project_cash_ledger_supplier_refund_receipt_idx
  on public.project_cash_ledger (tenant_id, supplier_refund_receipt_id)
  where supplier_refund_receipt_id is not null;

-- Patch the existing audited RPC without changing its validation or receipt behavior.
do $migration$
declare
  v_def text;
  v_old_decl text := E'  v_receipt_id uuid;\n  v_remaining numeric;';
  v_new_decl text := E'  v_receipt_id uuid;\n  v_remaining numeric;\n  v_return_credit public.purchase_return_supplier_credits%rowtype;\n  v_project_id uuid;';
  v_old_insert text := '  insert into public.supplier_refund_receipts (';
  v_new_insert text := E'  select * into v_return_credit\n  from public.purchase_return_supplier_credits\n  where tenant_id = v_receivable.tenant_id\n    and id = v_receivable.source_return_credit_id\n    and decision = ''refund''\n  for update;\n\n  if not found then\n    raise exception ''Referensi kredit Return refund tidak valid'';\n  end if;\n\n  select project_id into v_project_id\n  from public.purchase_requests\n  where tenant_id = v_receivable.tenant_id\n    and id = v_return_credit.source_purchase_request_id;\n\n  if v_project_id is null then\n    raise exception ''Project asal Return tidak ditemukan'';\n  end if;\n\n  insert into public.supplier_refund_receipts (';
  v_old_after_insert text := E'  ) returning id into v_receipt_id;\n\n  update public.supplier_receivables';
  v_new_after_insert text := E'  ) returning id into v_receipt_id;\n\n  -- A received supplier refund is real cash entering this Project, recorded once.\n  insert into public.project_cash_ledger (\n    tenant_id, project_id, supplier_refund_receipt_id, entry_type, amount, description, created_by\n  ) values (\n    v_receivable.tenant_id, v_project_id, v_receipt_id, ''credit'', round(p_amount, 2),\n    ''Penerimaan refund supplier dari Return'', p_actor_user_id\n  );\n\n  update public.supplier_receivables';
begin
  v_def := pg_get_functiondef(
    'public.record_supplier_refund_receipt_with_audit(uuid,numeric,timestamptz,text,text,text,uuid)'::regprocedure
  );

  if position(v_old_decl in v_def) = 0 then
    raise exception 'Refund RPC declaration anchor not found; migration stopped';
  end if;
  v_def := replace(v_def, v_old_decl, v_new_decl);

  if position(v_old_insert in v_def) = 0 then
    raise exception 'Refund receipt insert anchor not found; migration stopped';
  end if;
  v_def := replace(v_def, v_old_insert, v_new_insert);

  if position(v_old_after_insert in v_def) = 0 then
    raise exception 'Refund receipt ledger anchor not found; migration stopped';
  end if;
  v_def := replace(v_def, v_old_after_insert, v_new_after_insert);

  execute v_def;
end;
$migration$;

commit;
