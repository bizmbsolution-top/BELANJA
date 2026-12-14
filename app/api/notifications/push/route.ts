import { NextResponse } from "next/server";
import { AuthorizationError, getAccessContext } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function authorizedContext() {
  try {
    const context = await getAccessContext();
    if (context.isOwner || !context.tenantId) {
      return { response: NextResponse.json({ error: "Akses tenant tidak tersedia." }, { status: 403 }) };
    }
    return { context };
  } catch (error) {
    if (error instanceof AuthorizationError) {
      const status = error.reason === "unauthenticated" ? 401 : 403;
      return { response: NextResponse.json({ error: error.message }, { status }) };
    }
    return { response: NextResponse.json({ error: "Status akses tidak dapat diverifikasi." }, { status: 500 }) };
  }
}

export async function GET() {
  const auth = await authorizedContext();
  if ("response" in auth) return auth.response;

  try {
    const admin = createAdminClient();
    const [preferenceResult, subscriptionResult] = await Promise.all([
      admin.from("notification_preferences")
        .select("push_enabled")
        .eq("tenant_id", auth.context.tenantId!)
        .eq("user_id", auth.context.userId)
        .maybeSingle(),
      admin.from("notification_push_subscriptions")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", auth.context.tenantId!)
        .eq("user_id", auth.context.userId)
        .is("revoked_at", null),
    ]);
    if (preferenceResult.error || subscriptionResult.error) {
      return NextResponse.json({ error: "Status notifikasi gagal dimuat." }, { status: 500 });
    }
    return NextResponse.json({
      publicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "",
      enabled: preferenceResult.data?.push_enabled === true && (subscriptionResult.count ?? 0) > 0,
    }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch {
    return NextResponse.json({ error: "Status notifikasi gagal dimuat." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await authorizedContext();
  if ("response" in auth) return auth.response;

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Data langganan tidak valid." }, { status: 400 });
  }

  const input = payload as {
    subscription?: { endpoint?: unknown; expirationTime?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    deviceLabel?: unknown;
  };
  const subscription = input?.subscription;
  const endpoint = typeof subscription?.endpoint === "string" ? subscription.endpoint : "";
  const p256dh = typeof subscription?.keys?.p256dh === "string" ? subscription.keys.p256dh : "";
  const authKey = typeof subscription?.keys?.auth === "string" ? subscription.keys.auth : "";
  let endpointUrl: URL;
  try { endpointUrl = new URL(endpoint); } catch {
    return NextResponse.json({ error: "Alamat push tidak valid." }, { status: 400 });
  }
  if (endpointUrl.protocol !== "https:" || !p256dh || !authKey) {
    return NextResponse.json({ error: "Data langganan push tidak lengkap." }, { status: 400 });
  }

  try {
    const admin = createAdminClient();
    const now = new Date().toISOString();
    const expiration = typeof subscription?.expirationTime === "number"
      ? new Date(subscription.expirationTime).toISOString()
      : null;

    const { error: subscriptionError } = await admin
      .from("notification_push_subscriptions")
      .upsert({
        tenant_id: auth.context.tenantId!,
        user_id: auth.context.userId,
        endpoint,
        p256dh_key: p256dh,
        auth_key: authKey,
        expiration_time: expiration,
        device_label: typeof input.deviceLabel === "string" ? input.deviceLabel.slice(0, 120) : null,
        user_agent: request.headers.get("user-agent"),
        last_seen_at: now,
        revoked_at: null,
      }, { onConflict: "endpoint" });
    if (subscriptionError) throw subscriptionError;

    const { data: current, error: preferenceReadError } = await admin
      .from("notification_preferences")
      .select("sound_enabled,quiet_mode_enabled,quiet_mode_start,quiet_mode_end")
      .eq("tenant_id", auth.context.tenantId!)
      .eq("user_id", auth.context.userId)
      .maybeSingle();
    if (preferenceReadError) throw preferenceReadError;

    const { error: preferenceWriteError } = await admin
      .from("notification_preferences")
      .upsert({
        tenant_id: auth.context.tenantId!,
        user_id: auth.context.userId,
        sound_enabled: current?.sound_enabled ?? true,
        push_enabled: true,
        quiet_mode_enabled: current?.quiet_mode_enabled ?? false,
        quiet_mode_start: current?.quiet_mode_start ?? null,
        quiet_mode_end: current?.quiet_mode_end ?? null,
        updated_at: now,
      }, { onConflict: "tenant_id,user_id" });
    if (preferenceWriteError) throw preferenceWriteError;

    return NextResponse.json({ ok: true, enabled: true });
  } catch {
    return NextResponse.json({ error: "Langganan notifikasi gagal disimpan." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const auth = await authorizedContext();
  if ("response" in auth) return auth.response;

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Permintaan tidak valid." }, { status: 400 });
  }
  const endpoint = (payload as { endpoint?: unknown })?.endpoint;
  if (typeof endpoint !== "string" || !endpoint.startsWith("https://")) {
    return NextResponse.json({ error: "Alamat push tidak valid." }, { status: 400 });
  }

  try {
    const admin = createAdminClient();
    const { error: revokeError } = await admin
      .from("notification_push_subscriptions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("tenant_id", auth.context.tenantId!)
      .eq("user_id", auth.context.userId)
      .eq("endpoint", endpoint)
      .is("revoked_at", null);
    if (revokeError) throw revokeError;

    const { count, error: countError } = await admin
      .from("notification_push_subscriptions")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", auth.context.tenantId!)
      .eq("user_id", auth.context.userId)
      .is("revoked_at", null);
    if (countError) throw countError;

    const { data: current } = await admin
      .from("notification_preferences")
      .select("sound_enabled,quiet_mode_enabled,quiet_mode_start,quiet_mode_end")
      .eq("tenant_id", auth.context.tenantId!)
      .eq("user_id", auth.context.userId)
      .maybeSingle();

    const { error: preferenceError } = await admin
      .from("notification_preferences")
      .upsert({
        tenant_id: auth.context.tenantId!,
        user_id: auth.context.userId,
        sound_enabled: current?.sound_enabled ?? true,
        push_enabled: (count ?? 0) > 0,
        quiet_mode_enabled: current?.quiet_mode_enabled ?? false,
        quiet_mode_start: current?.quiet_mode_start ?? null,
        quiet_mode_end: current?.quiet_mode_end ?? null,
        updated_at: new Date().toISOString(),
      }, { onConflict: "tenant_id,user_id" });
    if (preferenceError) throw preferenceError;

    return NextResponse.json({ ok: true, enabled: (count ?? 0) > 0 });
  } catch {
    return NextResponse.json({ error: "Langganan notifikasi gagal dinonaktifkan." }, { status: 500 });
  }
}
