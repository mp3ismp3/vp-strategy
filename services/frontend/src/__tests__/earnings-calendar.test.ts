import { describe, expect, it } from "vitest";
import { nextTwoMonths, calendarMonths, calendarCells, normalizeEarnings } from "@/lib/earnings-calendar";

describe("AI earnings calendar", () => {
  it("includes today through two calendar months later, clamping the final day", () => {
    expect(nextTwoMonths(new Date("2026-12-15T12:00:00Z"))).toEqual({ from: "2026-12-15", to: "2027-02-15" });
    expect(nextTwoMonths(new Date("2028-02-20T12:00:00Z"))).toEqual({ from: "2028-02-20", to: "2028-04-20" });
    expect(calendarMonths("2026-12-15", "2027-02-15")).toEqual([{ year: 2026, month: 12 }, { year: 2027, month: 1 }, { year: 2027, month: 2 }]);
    expect(nextTwoMonths(new Date("2027-12-31T12:00:00Z")).to).toBe("2028-02-29");
    expect(calendarCells(2027, 1).filter(Boolean)).toHaveLength(31);
  });
  it("uses New York's date around midnight and daylight saving time", () => {
    expect(nextTwoMonths(new Date("2027-01-01T02:00:00Z")).from).toBe("2026-12-31");
    expect(nextTwoMonths(new Date("2027-07-01T03:30:00Z")).from).toBe("2027-06-30");
    expect(nextTwoMonths(new Date("2027-07-01T04:00:00Z")).from).toBe("2027-07-01");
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
