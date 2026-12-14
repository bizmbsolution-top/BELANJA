import { redirect } from "next/navigation";
import { requireActiveUser } from "@/lib/auth/authorization";
import BusinessSummaryData from "../business-summary-data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function BusinessSummaryPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const access = await requireActiveUser();
  if (access.activeRole !== "Management") redirect("/dashboard");
  return <BusinessSummaryData access={access} searchParams={searchParams} />;
}
