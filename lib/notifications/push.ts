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
};

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * Transactional notifications are mandatory at the BELANJA delivery layer:
 * every active device subscription receives a non-silent Web Push request.
 * OS permission, device connectivity, Focus/DND, and browser settings remain
 * under the device owner's control and cannot be overridden by a website.
 */
export async function sendNotificationPushes(rows: PushRow[]): Promise<void> {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;

  if (!rows.length) return;
  if (!publicKey || !privateKey || !subject) {
    console.error("[NOTIFICATION PUSH]", {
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
            stage: "lookup",
            result: "subscription_lookup_failed",
          });
          return;
        }

        if (!subscriptions?.length) {
          console.info("[NOTIFICATION PUSH]", {
            stage: "subscription",
            result: "no_active_subscription",
          });
          return;
        }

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
            }), { TTL: 60, urgency: "high" });

            console.info("[NOTIFICATION PUSH]", {
              stage: "send",
              result: "accepted_by_push_service",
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
              });
            } else {
              console.error("[NOTIFICATION PUSH]", {
                stage: "send",
                result: "push_service_error",
                statusCode,
                errorName: errorName(error),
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
