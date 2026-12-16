import { createAdminClient } from "@/lib/supabase/admin";
import { notifyTenantRoles } from "@/lib/notifications/delivery";

export const dynamic = "force-dynamic";

function jakartaDate(value: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? "";
  return get("year") + "-" + get("month") + "-" + get("day");
}

function addDays(date: string, days: number) {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + days));
  return value.toISOString().slice(0, 10);
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ ok: false, error: "CRON_SECRET belum dikonfigurasi." }, { status: 503 });
  if (request.headers.get("authorization") !== "Bearer " + secret) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const today = jakartaDate(new Date());
  const tomorrow = addDays(today, 1);
  const admin = createAdminClient();
  const { data: orders, error } = await admin.from("purchase_requests")
    .select("id,tenant_id,project_id,code,expected_delivery_date")
    .eq("status", "Menunggu Barang")
    .in("expected_delivery_date", [today, tomorrow]);

  if (error) {
    console.error("[PURCHASE DELIVERY REMINDER]", { stage: "query", error: error.message });
    return Response.json({ ok: false, error: "Data PO gagal diperiksa." }, { status: 500 });
  }

  let h1Count = 0;
  let dueCount = 0;
  for (const order of orders ?? []) {
    if (!order.tenant_id || !order.project_id || !order.expected_delivery_date) continue;
    const isDue = order.expected_delivery_date === today;
    const eventKey = isDue
      ? "purchase.delivery.reminder.due." + today
      : "purchase.delivery.reminder.h1." + tomorrow;
    await notifyTenantRoles({
      tenantId: order.tenant_id,
      actorUserId: null,
      recipientRoles: ["Procurement", "Management"],
      eventKey,
      title: isDue ? "Jadwal Kedatangan Barang Hari Ini" : "Pengingat Kedatangan Barang Besok",
      body: isDue
        ? "PO " + order.code + " dijadwalkan tiba hari ini. Periksa kesiapan penerimaan barang."
        : "PO " + order.code + " dijadwalkan tiba besok. Pastikan kesiapan penerimaan barang.",
      entityType: "purchase_request",
      entityId: order.id,
      projectId: order.project_id,
      targetPath: "/dashboard/pembelian",
    });
    if (isDue) dueCount += 1;
    else h1Count += 1;
  }

  return Response.json({
    ok: true,
    businessDate: today,
    h1Orders: h1Count,
    dueTodayOrders: dueCount,
    checkedOrders: (orders ?? []).length,
  });
}
