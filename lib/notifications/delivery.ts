import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { sendNotificationPushes } from "@/lib/notifications/push";

type NotifyInput = {
  tenantId: string | null;
  actorUserId: string;
  recipientRoles: string[];
  eventKey: string;
  title: string;
  body: string;
  entityType: string;
  entityId: string;
  projectId: string;
  targetPath: string;
  recipientUserIds?: string[];
  warehouseIds?: string[];
};

/**
 * Best-effort transaction notification delivery.
 * Recipients are resolved from active tenant membership + active profile roles.
 * Finance/Management follow existing transaction access rules and are not
 * restricted by project scope; other recipients must have all/selected access.
 * The actor is excluded and the unique dedupe key prevents duplicate delivery.
 * Notification failure must never fail the underlying transaction.
 */
export async function notifyTenantRoles(input: NotifyInput): Promise<void> {
  try {
    if (!input.tenantId || !input.recipientRoles.length) return;

    const admin = createAdminClient();
    const { data: members, error: memberError } = await admin
      .from("tenant_memberships")
      .select("user_id")
      .eq("tenant_id", input.tenantId)
      .eq("is_active", true);

    if (memberError || !members?.length) return;

    const directRecipientIds = new Set((input.recipientUserIds ?? []).filter((id) => id && id !== input.actorUserId));
    const userIds = [...new Set([
      ...members.map((row) => row.user_id),
      ...directRecipientIds,
    ])].filter((id) => id !== input.actorUserId);
    if (!userIds.length) return;

    const { data: profiles, error: profileError } = await admin
      .from("tenant_user_access_profiles")
      .select("user_id,roles")
      .eq("tenant_id", input.tenantId)
      .eq("is_active", true)
      .in("user_id", userIds);

    if (profileError || !profiles?.length) return;

    const matching = profiles.filter((profile) =>
      (Array.isArray(profile.roles) && profile.roles.some((role: string) => input.recipientRoles.includes(role))) ||
      directRecipientIds.has(profile.user_id)
    );
    if (!matching.length) return;

    const needsProjectScope = matching
      .filter((profile) => !profile.roles.some((role: string) =>
        ["Finance", "Management"].includes(role) && input.recipientRoles.includes(role)
      ))
      .map((profile) => profile.user_id);

    const scopedUserIds = new Set<string>();
    if (needsProjectScope.length) {
      const { data: scopes, error: scopeError } = await admin
        .from("tenant_user_work_scopes")
        .select("user_id,scope_mode,resource_ids")
        .eq("tenant_id", input.tenantId)
        .eq("dimension", "project")
        .in("user_id", needsProjectScope);

      if (scopeError) return;
      for (const scope of scopes ?? []) {
        if (scope.scope_mode === "all" ||
          (scope.scope_mode === "selected" && Array.isArray(scope.resource_ids) &&
            scope.resource_ids.includes(input.projectId))) {
          scopedUserIds.add(scope.user_id);
        }
      }
    }

    const warehouseScopedUserIds = new Set<string>();
    if (input.recipientRoles.includes("Warehouse") && input.warehouseIds?.length) {
      const warehouseUsers = matching
        .filter((profile) => Array.isArray(profile.roles) && profile.roles.includes("Warehouse"))
        .map((profile) => profile.user_id);
      if (warehouseUsers.length) {
        const { data: warehouseScopes, error: warehouseScopeError } = await admin
          .from("tenant_user_work_scopes")
          .select("user_id,scope_mode,resource_ids")
          .eq("tenant_id", input.tenantId)
          .eq("dimension", "warehouse")
          .in("user_id", warehouseUsers);
        if (warehouseScopeError) return;
        for (const scope of warehouseScopes ?? []) {
          if (scope.scope_mode === "all" ||
            (scope.scope_mode === "selected" && Array.isArray(scope.resource_ids) &&
              input.warehouseIds.some((id) => scope.resource_ids.includes(id)))) {
            warehouseScopedUserIds.add(scope.user_id);
          }
        }
      }
    }

    const rows = matching
      .filter((profile) => {
        const hasFinanceOrManagement = profile.roles.some((role: string) =>
          ["Finance", "Management"].includes(role) && input.recipientRoles.includes(role)
        );
        const hasProjectAccess = hasFinanceOrManagement || scopedUserIds.has(profile.user_id);
        const needsWarehouseScope = input.recipientRoles.includes("Warehouse") &&
          Array.isArray(profile.roles) && profile.roles.includes("Warehouse");
        return hasProjectAccess && (!needsWarehouseScope || warehouseScopedUserIds.has(profile.user_id));
      })
      .map((profile) => ({
        tenant_id: input.tenantId,
        recipient_user_id: profile.user_id,
        actor_user_id: input.actorUserId,
        event_key: input.eventKey,
        title: input.title,
        body: input.body,
        entity_type: input.entityType,
        entity_id: input.entityId,
        target_path: input.targetPath,
        metadata: { project_id: input.projectId },
        dedupe_key: input.eventKey + ":" + input.entityId,
      }));

    if (!rows.length) return;
    const { data: inserted, error } = await admin.from("notifications").upsert(rows, {
      onConflict: "tenant_id,recipient_user_id,dedupe_key",
      ignoreDuplicates: true,
    }).select("id,tenant_id,recipient_user_id,title,body,target_path");
    if (error) {
      console.error("[NOTIFICATION DELIVERY]", error.message);
      return;
    }
    if (inserted?.length) await sendNotificationPushes(inserted);
  } catch (error) {
    console.error("[NOTIFICATION DELIVERY]", error);
  }
}
