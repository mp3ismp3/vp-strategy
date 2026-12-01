export const AI_COMPANIES: Record<string, string> = {
  NVDA: "NVIDIA", AMD: "AMD", MSFT: "Microsoft", GOOGL: "Alphabet", META: "Meta", AMZN: "Amazon", AAPL: "Apple", AVGO: "Broadcom", TSM: "TSMC", ORCL: "Oracle", PLTR: "Palantir", CRM: "Salesforce", ADBE: "Adobe", AI: "C3.ai", INTC: "Intel", SMCI: "Super Micro Computer", ARM: "Arm", MU: "Micron", ASML: "ASML", SNOW: "Snowflake",
};
export type EarningsEvent = { symbol: string; name: string; date: string; time: "bmo" | "amc" | "unknown" };
export function nextMonth(now: Date) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "numeric" }).formatToParts(now);
  const year = Number(parts.find(part => part.type === "year")?.value);
  const month = Number(parts.find(part => part.type === "month")?.value);
  const first = new Date(Date.UTC(year, month, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  return { year: first.getUTCFullYear(), month: first.getUTCMonth() + 1, from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}
export function calendarCells(year: number, month: number): (number | null)[] {
  const start = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: (number | null)[] = [...Array(start).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  return cells;
}
export function normalizeEarnings(payload: unknown, from: string, to: string): EarningsEvent[] {
  if (!payload || typeof payload !== "object" || !Array.isArray((payload as { earningsCalendar?: unknown }).earningsCalendar)) throw new Error("Invalid provider response");
  const events: EarningsEvent[] = [];
  const seen = new Set<string>();
  for (const row of (payload as { earningsCalendar: unknown[] }).earningsCalendar) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    if (typeof item.symbol !== "string" || !Object.hasOwn(AI_COMPANIES, item.symbol) || typeof item.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || item.date < from || item.date > to) continue;
    const key = `${item.symbol}:${item.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ symbol: item.symbol, name: AI_COMPANIES[item.symbol], date: item.date, time: item.hour === "bmo" || item.hour === "amc" ? item.hour : "unknown" });
  }
  return events.sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
}
