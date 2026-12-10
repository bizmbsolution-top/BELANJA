import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

export type NotificationRow = {
  id: string;
  event_key: string;
  title: string;
  body: string;
  entity_type: string | null;
  entity_id: string | null;
  target_path: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  read_at: string | null;
};

export type NotificationPreferences = {
  sound_enabled: boolean;
  push_enabled: boolean;
  quiet_mode_enabled: boolean;
  quiet_mode_start: string | null;
  quiet_mode_end: string | null;
};

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  sound_enabled: true,
  push_enabled: false,
  quiet_mode_enabled: false,
  quiet_mode_start: null,
  quiet_mode_end: null,
};

/**
 * Every query is constrained by both the verified user and active tenant.
 * This module is server-only because its admin client bypasses RLS.
 */
export async function listNotifications(
  tenantId: string,
  userId: string,
  limit = 30,
) {
  const admin = createAdminClient();
  const [rowsResult, unreadResult] = await Promise.all([
    admin
      .from("notifications")
      .select("id,event_key,title,body,entity_type,entity_id,target_path,metadata,created_at,read_at")
      .eq("tenant_id", tenantId)
      .eq("recipient_user_id", userId)
      .order("created_at", { ascending: false })
      .limit(limit),
    admin
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .eq("recipient_user_id", userId)
      .is("read_at", null),
  ]);

  if (rowsResult.error || unreadResult.error) {
    throw new Error("Pusat notifikasi gagal dimuat.");
  }

  return {
    notifications: (rowsResult.data ?? []) as NotificationRow[],
    unreadCount: unreadResult.count ?? 0,
  };
}

export async function markNotificationRead(
  tenantId: string,
  userId: string,
  notificationId: string,
) {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("id", notificationId)
    .eq("tenant_id", tenantId)
    .eq("recipient_user_id", userId)
    .is("read_at", null)
    .select("id")
    .maybeSingle();

  if (error) throw new Error("Status notifikasi gagal diperbarui.");
  return Boolean(data);
}

export async function markAllNotificationsRead(tenantId: string, userId: string) {
  const admin = createAdminClient();
  const { error } = await admin
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("recipient_user_id", userId)
    .is("read_at", null);

  if (error) throw new Error("Notifikasi gagal ditandai sudah dibaca.");
}

export async function getNotificationPreferences(
  tenantId: string,
  userId: string,
): Promise<NotificationPreferences> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("notification_preferences")
    .select("sound_enabled,push_enabled,quiet_mode_enabled,quiet_mode_start,quiet_mode_end")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw new Error("Preferensi notifikasi gagal dimuat.");
  if (!data) return DEFAULT_NOTIFICATION_PREFERENCES;

  return {
    sound_enabled: data.sound_enabled === true,
    push_enabled: data.push_enabled === true,
    quiet_mode_enabled: data.quiet_mode_enabled === true,
    quiet_mode_start: data.quiet_mode_start,
    quiet_mode_end: data.quiet_mode_end,
  };
}

export async function saveNotificationPreferences(
  tenantId: string,
  userId: string,
  preferences: NotificationPreferences,
) {
  const admin = createAdminClient();
  const { error } = await admin
    .from("notification_preferences")
    .upsert({
      tenant_id: tenantId,
      user_id: userId,
      ...preferences,
      updated_at: new Date().toISOString(),
    }, { onConflict: "tenant_id,user_id" });

  if (error) throw new Error("Preferensi notifikasi gagal disimpan.");
}
