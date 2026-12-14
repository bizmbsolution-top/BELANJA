import { NextResponse } from "next/server";
import { AuthorizationError, getAccessContext } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendNotificationPushes } from "@/lib/notifications/push";

export const dynamic = "force-dynamic";

export async function POST() {
  let context;
  try {
    context = await getAccessContext();
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.reason === "unauthenticated" ? 401 : 403 },
      );
    }
    return NextResponse.json({ error: "Status akses tidak dapat diverifikasi." }, { status: 500 });
  }

  if (context.isOwner || !context.tenantId || !context.roles.some((role) => ["Procurement", "Cashier", "Finance", "Sales", "Management"].includes(role))) {
    return NextResponse.json({ error: "Uji notifikasi tidak tersedia untuk role ini." }, { status: 403 });
  }

  try {
    const admin = createAdminClient();
    const [preferenceResult, subscriptionResult] = await Promise.all([
      admin.from("notification_preferences")
        .select("push_enabled")
        .eq("tenant_id", context.tenantId)
        .eq("user_id", context.userId)
        .maybeSingle(),
      admin.from("notification_push_subscriptions")
        .select("id")
        .eq("tenant_id", context.tenantId)
        .eq("user_id", context.userId)
        .is("revoked_at", null)
        .limit(1),
    ]);

    if (preferenceResult.error || subscriptionResult.error) {
      return NextResponse.json({ error: "Status perangkat gagal diverifikasi." }, { status: 500 });
    }
    if (preferenceResult.data?.push_enabled !== true || !subscriptionResult.data?.length) {
      return NextResponse.json({ error: "Aktifkan Web Push pada perangkat ini terlebih dahulu." }, { status: 409 });
    }

    const testId = crypto.randomUUID();
    const { data: inserted, error } = await admin.from("notifications").insert({
      tenant_id: context.tenantId,
      recipient_user_id: context.userId,
      actor_user_id: context.userId,
      event_key: "notification.push.test",
      title: "Uji Notifikasi BELANJA",
      body: "Web Push BELANJA berhasil dipicu. Ini hanya pesan uji, bukan transaksi.",
      entity_type: "notification_test",
      entity_id: testId,
      target_path: "/dashboard",
      metadata: { test: true, source: "preview" },
      dedupe_key: "notification.push.test:" + testId,
    }).select("id,tenant_id,recipient_user_id,title,body,target_path").single();

    if (error || !inserted) {
      console.error("[NOTIFICATION TEST]", error?.message);
      return NextResponse.json({ error: "Notifikasi uji gagal dibuat." }, { status: 500 });
    }

    await sendNotificationPushes([inserted]);
    return NextResponse.json({ ok: true, message: "Notifikasi uji telah dipicu untuk perangkat ini." });
  } catch (error) {
    console.error("[NOTIFICATION TEST]", error);
    return NextResponse.json({ error: "Notifikasi uji gagal diproses." }, { status: 500 });
  }
}
