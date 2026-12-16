-- Create missing private buckets matching Production. No objects copied.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values ('expense-payment-evidence','expense-payment-evidence',false,10485760,array['application/pdf','image/jpeg','image/png']) on conflict (id) do nothing;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values ('inventory-lot-quarantine-evidence','inventory-lot-quarantine-evidence',false,10485760,array['image/jpeg','image/png','image/webp']) on conflict (id) do nothing;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values ('sales-settlement-evidence','sales-settlement-evidence',false,10485760,array['application/pdf','image/jpeg','image/png']) on conflict (id) do nothing;
