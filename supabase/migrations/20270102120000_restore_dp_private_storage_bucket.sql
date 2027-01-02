-- BELANJA: private storage bucket for DP supporting/payment evidence.
-- Configuration only; does not modify or copy any business transaction data.
begin;
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values (
  'purchase-down-payment-evidence',
  'purchase-down-payment-evidence',
  false,
  10485760,
  array['application/pdf','image/jpeg','image/png']::text[]
)
on conflict (id) do update
set public=false,
    file_size_limit=excluded.file_size_limit,
    allowed_mime_types=excluded.allowed_mime_types;
commit;
