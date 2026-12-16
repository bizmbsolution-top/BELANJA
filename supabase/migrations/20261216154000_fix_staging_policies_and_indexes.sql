-- Match Production UPDATE policy USING clauses and remove obsolete global unique name indexes.
DROP POLICY IF EXISTS "expense_payment_documents_tenant_member_update" ON public."expense_payment_documents";
CREATE POLICY "expense_payment_documents_tenant_member_update" ON public."expense_payment_documents" AS PERMISSIVE FOR UPDATE TO authenticated USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = expense_payment_documents.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = expense_payment_documents.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));
DROP POLICY IF EXISTS "sales_invoice_deduction_components_tenant_member_update" ON public."sales_invoice_deduction_components";
CREATE POLICY "sales_invoice_deduction_components_tenant_member_update" ON public."sales_invoice_deduction_components" AS PERMISSIVE FOR UPDATE TO authenticated USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_invoice_deduction_components.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_invoice_deduction_components.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));
DROP POLICY IF EXISTS "sales_order_settlement_deductions_tenant_member_update" ON public."sales_order_settlement_deductions";
CREATE POLICY "sales_order_settlement_deductions_tenant_member_update" ON public."sales_order_settlement_deductions" AS PERMISSIVE FOR UPDATE TO authenticated USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlement_deductions.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlement_deductions.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));
DROP POLICY IF EXISTS "sales_order_settlements_tenant_member_update" ON public."sales_order_settlements";
CREATE POLICY "sales_order_settlements_tenant_member_update" ON public."sales_order_settlements" AS PERMISSIVE FOR UPDATE TO authenticated USING ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlements.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM (tenant_memberships m
     JOIN tenants tn ON ((tn.id = m.tenant_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.tenant_id = sales_order_settlements.tenant_id) AND (m.is_active = true) AND (tn.status = 'active'::text)))));
DROP INDEX IF EXISTS public."projects_name_lower_uidx";
DROP INDEX IF EXISTS public."warehouses_name_lower_uidx";
DROP INDEX IF EXISTS public."expense_categories_name_lower_uidx";
