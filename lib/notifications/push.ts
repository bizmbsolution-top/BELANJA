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

function jakartaMinutes(): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

function isQuietNow(start: string | null, end: string | null): boolean {
  if (!start || !end) return false;
  const toMinutes = (value: string) => {
    const [hour, minute] = value.split(":").map(Number);
    return hour * 60 + minute;
  };
  const now = jakartaMinutes();
  const from = toMinutes(start);
  const until = toMinutes(end);
  return from <= until ? now >= from && now < until : now >= from || now < until;
}

/** Best-effort push delivery. Push failures never interrupt the transaction. */
export async function sendNotificationPushes(rows: PushRow[]): Promise<void> {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!rows.length || !publicKey || !privateKey || !subject) return;

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    const admin = createAdminClient();

    await Promise.all(rows.map(async (row) => {
      try {
        const [preferenceResult, subscriptionsResult] = await Promise.all([
          admin.from("notification_preferences")
            .select("push_enabled,sound_enabled,quiet_mode_enabled,quiet_mode_start,quiet_mode_end")
            .eq("tenant_id", row.tenant_id)
            .eq("user_id", row.recipient_user_id)
            .maybeSingle(),
          admin.from("notification_push_subscriptions")
            .select("endpoint,p256dh_key,auth_key")
            .eq("tenant_id", row.tenant_id)
            .eq("user_id", row.recipient_user_id)
            .is("revoked_at", null),
        ]);

        if (preferenceResult.error || subscriptionsResult.error) return;
        const preferences = preferenceResult.data;
        if (preferences?.push_enabled !== true) return;
        if (preferences.quiet_mode_enabled &&
          isQuietNow(preferences.quiet_mode_start, preferences.quiet_mode_end)) return;

        const subscriptions = subscriptionsResult.data ?? [];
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
              silent: preferences.sound_enabled !== true,
            }), { TTL: 60, urgency: "normal" });
          } catch (error) {
            const statusCode = typeof error === "object" && error !== null && "statusCode" in error
              ? Number((error as { statusCode?: unknown }).statusCode)
              : 0;
            if (statusCode === 404 || statusCode === 410) {
              await admin.from("notification_push_subscriptions")
                .update({ revoked_at: new Date().toISOString() })
                .eq("endpoint", subscription.endpoint);
            } else {
              console.error("[NOTIFICATION PUSH]", error);
            }
          }
        }));
      } catch (error) {
        console.error("[NOTIFICATION PUSH]", error);
      }
    }));
  } catch (error) {
    console.error("[NOTIFICATION PUSH]", error);
  }
}
