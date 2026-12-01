import { describe, expect, it } from "vitest";
import { nextMonth, calendarCells, normalizeEarnings } from "@/lib/earnings-calendar";

describe("AI earnings calendar", () => {
  it("handles year rollover and complete calendar weeks", () => {
    expect(nextMonth(new Date("2026-12-15T12:00:00Z"))).toEqual({ year: 2027, month: 1, from: "2027-01-01", to: "2027-01-31" });
    const cells = calendarCells(2027, 1);
    expect(cells.length % 7).toBe(0);
    expect(cells.filter(Boolean)).toHaveLength(31);
  });
  it("uses the New York calendar at month boundaries", () => {
    expect(nextMonth(new Date("2027-01-01T02:00:00Z")).from).toBe("2027-01-01");
    expect(nextMonth(new Date("2027-07-01T03:30:00Z")).from).toBe("2027-07-01");
    expect(nextMonth(new Date("2027-07-01T04:00:00Z")).from).toBe("2027-08-01");
  });
  it("filters companies and dates, deduplicates, and retains unknown release times", () => {
    const events = normalizeEarnings({ earningsCalendar: [
      { symbol: "NVDA", date: "2027-01-03", hour: "amc" },
      { symbol: "NVDA", date: "2027-01-03", hour: "amc" },
      { symbol: "MSFT", date: "2027-01-04", hour: "unknown" },
      { symbol: "XYZ", date: "2027-01-03" },
      { symbol: "AMD", date: "2027-02-03" },
    ] }, "2027-01-01", "2027-01-31");
    expect(events.map(e => [e.symbol, e.time])).toEqual([["NVDA", "amc"], ["MSFT", "unknown"]]);
    expect(() => normalizeEarnings({}, "2027-01-01", "2027-01-31")).toThrow();
  });
});
