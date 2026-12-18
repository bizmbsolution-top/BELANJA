-- Only supplier receivables explicitly approved by the supplier may be
-- automatically allocated against a later purchase receipt.
--
-- Preserve the existing function body and privileges; make a guarded,
-- single-fragment replacement so this migration fails closed if the source
-- definition has drifted.

do $migration$
declare
  v_signature regprocedure :=
    'public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid)'::regprocedure;
  v_definition text;
  v_old text := E'and remaining_amount > 0\n        order by created_at, id';
  v_new text := E'and status = ''Disetujui''\n          and remaining_amount > 0\n        order by created_at, id';
begin
  select pg_get_functiondef(v_signature) into v_definition;

  if position(v_old in v_definition) = 0 then
    raise exception 'Expected supplier receivable allocation fragment not found; migration aborted';
  end if;

  if position(v_old in substring(v_definition from position(v_old in v_definition) + length(v_old))) > 0 then
    raise exception 'Expected supplier receivable allocation fragment is not unique; migration aborted';
  end if;

  v_definition := replace(v_definition, v_old, v_new);

  if position(v_new in v_definition) = 0 then
    raise exception 'Failed to add approved-status filter; migration aborted';
  end if;

  execute v_definition;
end;
$migration$;
