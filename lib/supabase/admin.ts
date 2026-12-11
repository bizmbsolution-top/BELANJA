import { cache } from "react";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { describeMissingSupabaseConfig, resolveSecretKey, resolveSupabaseUrl } from "./env";

/**
 * Server-only privileged client. Bypasses Row Level Security.
 *
 * Never import this from a Client Component, never pass the returned client to
 * one, and never log the key.
 */
export function createAdminClient() {
  const url = resolveSupabaseUrl();
  const secret = resolveSecretKey();

  if (!url || !secret) {
    const missing = describeMissingSupabaseConfig();
    throw new Error(
      `Supabase admin client is not configured. Missing: ${missing.join(", ")}.`,
    );
  }

  return createSupabaseClient(url, secret.key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

/**
 * Shares the active tenant profile query across Server Components in the
 * same request. React cache is request-scoped; it does not persist stale
 * tenant branding between requests.
 */
export const getTenantProfile = cache(async (tenantId: string) => {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("tenants")
    .select("name,logo_url")
    .eq("id", tenantId)
    .maybeSingle();

  if (error || !data) return null;
  return { name: data.name, logo_url: data.logo_url };
});
