import { NextResponse } from "next/server";
import { AuthorizationError, getAccessContext } from "@/lib/auth/authorization";
import {
  getNotificationPreferences,
  saveNotificationPreferences,
  type NotificationPreferences,
} from "@/lib/notifications/service";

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

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isTimeOrNull(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(value));
}

export async function GET() {
  const auth = await authorizedContext();
  if ("response" in auth) return auth.response;

  try {
    const preferences = await getNotificationPreferences(auth.context.tenantId!, auth.context.userId);
    return NextResponse.json({ preferences }, {
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    });
  } catch {
    return NextResponse.json({ error: "Preferensi notifikasi gagal dimuat." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const auth = await authorizedContext();
  if ("response" in auth) return auth.response;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Permintaan tidak valid." }, { status: 400 });
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return NextResponse.json({ error: "Preferensi tidak valid." }, { status: 400 });
  }

  const input = payload as Record<string, unknown>;
  const { sound_enabled, push_enabled, quiet_mode_enabled, quiet_mode_start, quiet_mode_end } = input;

  if (
    !isBoolean(sound_enabled) ||
    !isBoolean(push_enabled) ||
    !isBoolean(quiet_mode_enabled) ||
    !isTimeOrNull(quiet_mode_start) ||
    !isTimeOrNull(quiet_mode_end) ||
    ((quiet_mode_start === null) !== (quiet_mode_end === null))
  ) {
    return NextResponse.json({ error: "Pengaturan notifikasi tidak valid." }, { status: 400 });
  }

  const preferences: NotificationPreferences = {
    sound_enabled,
    push_enabled,
    quiet_mode_enabled,
    quiet_mode_start,
    quiet_mode_end,
  };

  try {
    await saveNotificationPreferences(auth.context.tenantId!, auth.context.userId, preferences);
    return NextResponse.json({ ok: true, preferences });
  } catch {
    return NextResponse.json({ error: "Preferensi notifikasi gagal disimpan." }, { status: 500 });
  }
}
