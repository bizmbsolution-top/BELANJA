-- Expense category names are unique within a tenant, not globally.
-- Preserve the globally sequenced EXP codes and all existing category rows.

drop index if exists public.expense_categories_name_lower_uidx;

create unique index expense_categories_tenant_name_lower_uidx
  on public.expense_categories (tenant_id, lower(name));
