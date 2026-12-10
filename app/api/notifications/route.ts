import { NextResponse } from "next/server";
import { AuthorizationError, getAccessContext } from "@/lib/auth/authorization";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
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

export async function GET(request: Request) {
  const auth = await authorizedContext();
  if ("response" in auth) return auth.response;

  const url = new URL(request.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? 30);
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 30;

  try {
    const result = await listNotifications(auth.context.tenantId!, auth.context.userId, limit);
    return NextResponse.json(result, {
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    });
  } catch {
    return NextResponse.json({ error: "Pusat notifikasi gagal dimuat." }, { status: 500 });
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
    return NextResponse.json({ error: "Permintaan tidak valid." }, { status: 400 });
  }

  const input = payload as { action?: unknown; notificationId?: unknown };
  try {
    if (input.action === "read_all") {
      await markAllNotificationsRead(auth.context.tenantId!, auth.context.userId);
      return NextResponse.json({ ok: true });
    }

    if (input.action === "read" && typeof input.notificationId === "string"
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.notificationId)) {
      const updated = await markNotificationRead(
        auth.context.tenantId!,
        auth.context.userId,
        input.notificationId,
      );
      return NextResponse.json({ ok: true, updated });
    }

    return NextResponse.json({ error: "Aksi notifikasi tidak valid." }, { status: 400 });
  } catch {
    return NextResponse.json({ error: "Status notifikasi gagal diperbarui." }, { status: 500 });
  }
}
