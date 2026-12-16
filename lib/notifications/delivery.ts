import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { sendNotificationPushes } from "@/lib/notifications/push";

type NotifyInput = {
  tenantId: string | null;
  actorUserId: string | null;
  recipientRoles: string[];
  eventKey: string;
  title: string;
  body: string;
  entityType: string;
  entityId: string;
  projectId: string;
  targetPath: string;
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

    if (memberError || !members?.length) {
      console.warn("[NOTIFICATION DELIVERY]", {
        eventKey: input.eventKey,
        stage: "membership_lookup",
        result: memberError ? "query_failed" : "no_active_members",
        errorName: memberError?.name,
      });
      return;
    }

    const userIds = members.map((row) => row.user_id).filter((id) => !input.actorUserId || id !== input.actorUserId);
    if (!userIds.length) {
      console.warn("[NOTIFICATION DELIVERY]", { eventKey: input.eventKey, stage: "membership_lookup", result: "no_other_recipients" });
      return;
    }

    const { data: profiles, error: profileError } = await admin
      .from("tenant_user_access_profiles")
      .select("user_id,roles")
      .eq("tenant_id", input.tenantId)
      .eq("is_active", true)
      .in("user_id", userIds);

    if (profileError || !profiles?.length) {
      console.warn("[NOTIFICATION DELIVERY]", {
        eventKey: input.eventKey,
        stage: "role_lookup",
        result: profileError ? "query_failed" : "no_active_profiles",
        errorName: profileError?.name,
      });
      return;
    }

    const matching = profiles.filter((profile) =>
      Array.isArray(profile.roles) && profile.roles.some((role: string) => input.recipientRoles.includes(role))
    );
    if (!matching.length) {
      console.warn("[NOTIFICATION DELIVERY]", { eventKey: input.eventKey, stage: "role_lookup", result: "no_matching_roles" });
      return;
    }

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

      if (scopeError) {
        console.error("[NOTIFICATION DELIVERY]", {
          eventKey: input.eventKey,
          stage: "project_scope_lookup",
          result: "query_failed",
          errorName: scopeError.name,
        });
        return;
      }
      for (const scope of scopes ?? []) {
        if (scope.scope_mode === "all" ||
          (scope.scope_mode === "selected" && Array.isArray(scope.resource_ids) &&
            scope.resource_ids.includes(input.projectId))) {
          scopedUserIds.add(scope.user_id);
        }
      }
    }

    const rows = matching
      .filter((profile) => profile.roles.some((role: string) =>
        ["Finance", "Management"].includes(role) && input.recipientRoles.includes(role)
      ) || scopedUserIds.has(profile.user_id))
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
        metadata: {
          project_id: input.projectId,
          recipient_roles: profile.roles.filter((role: string) => input.recipientRoles.includes(role)),
        },
        dedupe_key: input.eventKey + ":" + input.entityId,
      }));

    if (!rows.length) {
      console.warn("[NOTIFICATION DELIVERY]", { eventKey: input.eventKey, stage: "recipient_resolution", result: "no_recipients_after_scope" });
      return;
    }
    console.info("[NOTIFICATION DELIVERY]", {
      eventKey: input.eventKey,
      stage: "recipient_resolution",
      result: "recipients_resolved",
      recipientCount: rows.length,
    });
    const { data: inserted, error } = await admin.from("notifications").upsert(rows, {
      onConflict: "tenant_id,recipient_user_id,dedupe_key",
      ignoreDuplicates: true,
    }).select("id,tenant_id,recipient_user_id,title,body,target_path,metadata");
    if (error) {
      console.error("[NOTIFICATION DELIVERY]", {
        eventKey: input.eventKey,
        stage: "notification_insert",
        result: "failed",
        errorName: error.name,
      });
      return;
    }
    console.info("[NOTIFICATION DELIVERY]", {
      eventKey: input.eventKey,
      stage: "notification_insert",
      result: "completed",
      insertedCount: inserted?.length ?? 0,
    });
    if (inserted?.length) await sendNotificationPushes(inserted);
  } catch (error) {
    console.error("[NOTIFICATION DELIVERY]", error);
  }
}


/**
 * Send a transaction update to explicit users in the same active tenant.
 * Used for status changes that must reach the original expense applicant,
 * independently of that user's current role or project scope.
 */
export async function notifyTenantUsers(input: {
  tenantId: string | null;
  actorUserId: string;
  recipientUserIds: string[];
  eventKey: string;
  title: string;
  body: string;
  entityType: string;
  entityId: string;
  targetPath: string;
}): Promise<void> {
  try {
    if (!input.tenantId || !input.recipientUserIds.length) return;
    const requestedIds = [...new Set(input.recipientUserIds)].filter((id) => id && id !== input.actorUserId);
    if (!requestedIds.length) return;

    const admin = createAdminClient();
    const { data: members, error: memberError } = await admin
      .from("tenant_memberships")
      .select("user_id")
      .eq("tenant_id", input.tenantId)
      .eq("is_active", true)
      .in("user_id", requestedIds);

    if (memberError) {
      console.error("[NOTIFICATION DELIVERY]", { eventKey: input.eventKey, stage: "explicit_recipient_lookup", result: "failed" });
      return;
    }
    const recipients = (members ?? []).map((row) => row.user_id);
    if (!recipients.length) {
      console.warn("[NOTIFICATION DELIVERY]", { eventKey: input.eventKey, stage: "explicit_recipient_lookup", result: "no_active_recipients" });
      return;
    }

    const rows = recipients.map((userId) => ({
      tenant_id: input.tenantId,
      recipient_user_id: userId,
      actor_user_id: input.actorUserId,
      event_key: input.eventKey,
      title: input.title,
      body: input.body,
      entity_type: input.entityType,
      entity_id: input.entityId,
      target_path: input.targetPath,
      metadata: { recipient_roles: ["original_applicant"] },
      dedupe_key: input.eventKey + ":" + input.entityId,
    }));

    const { data: inserted, error } = await admin.from("notifications").upsert(rows, {
      onConflict: "tenant_id,recipient_user_id,dedupe_key",
      ignoreDuplicates: true,
    }).select("id,tenant_id,recipient_user_id,title,body,target_path");

    if (error) {
      console.error("[NOTIFICATION DELIVERY]", { eventKey: input.eventKey, stage: "insert", result: "failed", errorName: error.name });
      return;
    }
    console.info("[NOTIFICATION DELIVERY]", {
      eventKey: input.eventKey,
      stage: "insert",
      result: "completed",
      recipientCount: recipients.length,
      insertedCount: inserted?.length ?? 0,
    });
    if (inserted?.length) await sendNotificationPushes(inserted);
  } catch (error) {
    console.error("[NOTIFICATION DELIVERY]", {
      eventKey: input.eventKey,
      stage: "explicit_recipient_delivery",
      result: "unexpected_error",
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
}
