-- BELANJA Development Storage bucket metadata.
-- Apply only after the public schema baseline has been restored in Development.
-- Intentionally copies bucket configuration only; never copies Production objects.
-- Keep private evidence buckets private. The app handles uploads and signed URLs server-side.

INSERT INTO storage.buckets (
  id, name, public, file_size_limit, allowed_mime_types
)
VALUES
  ('cashier-fund-evidence', 'cashier-fund-evidence', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png']::text[]),
  ('expense-billings', 'expense-billings', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png']::text[]),
  ('expense-payment-evidence', 'expense-payment-evidence', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png']::text[]),
  ('inventory-lot-quarantine-evidence', 'inventory-lot-quarantine-evidence', false, 10485760, ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]),
  ('purchase-payment-evidence', 'purchase-payment-evidence', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png']::text[]),
  ('purchase-receipt-evidence', 'purchase-receipt-evidence', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png']::text[]),
  ('sales-buyer-ba-evidence', 'sales-buyer-ba-evidence', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png']::text[]),
  ('sales-settlement-evidence', 'sales-settlement-evidence', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png']::text[]),
  ('tenant-branding', 'tenant-branding', true, 2097152, ARRAY['image/png', 'image/jpeg', 'image/webp']::text[])
ON CONFLICT (id) DO UPDATE
SET
  name = EXCLUDED.name,
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types,
  updated_at = now();
