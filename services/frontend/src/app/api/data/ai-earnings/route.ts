import { NextResponse } from "next/server";
import { getServerPlan } from "@/lib/server-entitlement";
import { nextThirtyDays, normalizeEarnings } from "@/lib/earnings-calendar";

export async function GET() {
  const plan = await getServerPlan();
  if (!plan) return NextResponse.json({ error: "請登入以查看財報月曆。" }, { status: 401 });
  const key = process.env.FINNHUB_API_KEY;
  if (!key) return NextResponse.json({ error: "財報資料來源尚未設定。" }, { status: 503 });
  const range = nextThirtyDays(new Date());
  try {
    const url = new URL("https://finnhub.io/api/v1/calendar/earnings");
    url.searchParams.set("from", range.from);
    url.searchParams.set("to", range.to);
    const response = await fetch(url, { headers: { "X-Finnhub-Token": key }, signal: AbortSignal.timeout(10000), next: { revalidate: 3600 } });
    if (!response.ok) throw new Error("Provider unavailable");
    const events = normalizeEarnings(await response.json(), range.from, range.to);
    return NextResponse.json({ ...range, events }, { headers: { "Cache-Control": "private, max-age=300" } });
  } catch {
    return NextResponse.json({ error: "財報資料暫時無法取得，請稍後再試。" }, { status: 503 });
  }
}
