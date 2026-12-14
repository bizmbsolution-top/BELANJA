import "server-only";

import webpush from "web-push";
import { createAdminClient } from "@/lib/supabase/admin";

type PushRow = {
  id: string;
  tenant_id: string;
  recipient_user_id: string;
  title: string;
  body: string;
  target_path: string | null;
  metadata?: Record<string, unknown> | null;
};

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * Transactional notifications are mandatory at the BELANJA delivery layer.
 * User preferences and quiet mode do not suppress these pushes. The operating
 * system still controls whether a banner/sound is shown (permission, channel,
 * DND/focus, device state).
 */
export async function sendNotificationPushes(rows: PushRow[]): Promise<void> {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;

  if (!rows.length) return;

  if (!publicKey || !privateKey || !subject) {
    console.error("[NOTIFICATION PUSH]", {
      stage: "configuration",
      result: "missing_vapid_environment",
      publicKeyConfigured: Boolean(publicKey),
      privateKeyConfigured: Boolean(privateKey),
      subjectConfigured: Boolean(subject),
      rowCount: rows.length,
    });
    return;
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    const admin = createAdminClient();

    await Promise.all(rows.map(async (row) => {
      try {
        const { data: subscriptions, error } = await admin
          .from("notification_push_subscriptions")
          .select("endpoint,p256dh_key,auth_key")
          .eq("tenant_id", row.tenant_id)
          .eq("user_id", row.recipient_user_id)
          .is("revoked_at", null);

        if (error) {
          console.error("[NOTIFICATION PUSH]", {
            stage: "subscription_lookup",
            result: "database_lookup_failed",
            errorName: errorName(error),
          });
          return;
        }

        if (!subscriptions?.length) {
          console.info("[NOTIFICATION PUSH]", {
            stage: "subscription_lookup",
            result: "no_active_subscription",
            recipientRoles: Array.isArray(row.metadata?.recipient_roles) ? row.metadata.recipient_roles : ["unspecified"],
          });
          return;
        }

        console.info("[NOTIFICATION PUSH]", {
          stage: "subscription_lookup",
          result: "active_subscriptions_found",
          count: subscriptions.length,
          recipientRoles: Array.isArray(row.metadata?.recipient_roles) ? row.metadata.recipient_roles : ["unspecified"],
        });

        await Promise.all(subscriptions.map(async (subscription) => {
          try {
            await webpush.sendNotification({
              endpoint: subscription.endpoint,
              expirationTime: null,
              keys: {
                p256dh: subscription.p256dh_key,
                auth: subscription.auth_key,
              },
            }, JSON.stringify({
              id: row.id,
              title: row.title,
              body: row.body,
              url: row.target_path || "/dashboard",
              silent: false,
              mandatory: true,
            }), { TTL: 60 * 60, urgency: "high" });

            console.info("[NOTIFICATION PUSH]", {
              stage: "send",
              result: "accepted_by_push_service",
              recipientRoles: Array.isArray(row.metadata?.recipient_roles) ? row.metadata.recipient_roles : ["unspecified"],
            });
          } catch (error) {
            const statusCode = typeof error === "object" && error !== null && "statusCode" in error
              ? Number((error as { statusCode?: unknown }).statusCode)
              : 0;

            if (statusCode === 404 || statusCode === 410) {
              await admin.from("notification_push_subscriptions")
                .update({ revoked_at: new Date().toISOString() })
                .eq("endpoint", subscription.endpoint);
              console.warn("[NOTIFICATION PUSH]", {
                stage: "send",
                result: "subscription_expired_or_gone",
                statusCode,
                recipientRoles: Array.isArray(row.metadata?.recipient_roles) ? row.metadata.recipient_roles : ["unspecified"],
              });
            } else {
              console.error("[NOTIFICATION PUSH]", {
                stage: "send",
                result: "push_service_error",
                statusCode,
                errorName: errorName(error),
                recipientRoles: Array.isArray(row.metadata?.recipient_roles) ? row.metadata.recipient_roles : ["unspecified"],
              });
            }
          }
        }));
      } catch (error) {
        console.error("[NOTIFICATION PUSH]", {
          stage: "recipient",
          result: "unexpected_error",
          errorName: errorName(error),
        });
      }
    }));
  } catch (error) {
    console.error("[NOTIFICATION PUSH]", {
      stage: "setup",
      result: "unexpected_error",
      errorName: errorName(error),
    });
  }
}
