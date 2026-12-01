import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/data/ai-earnings/route";
import { getServerPlan } from "@/lib/server-entitlement";
vi.mock("@/lib/server-entitlement", () => ({ getServerPlan: vi.fn() }));
const plan = vi.mocked(getServerPlan);
const originalKey = process.env.FINNHUB_API_KEY;
afterEach(() => { process.env.FINNHUB_API_KEY = originalKey; vi.unstubAllGlobals(); vi.resetAllMocks(); });
describe("AI earnings API", () => {
  it("requires login", async () => {
    plan.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });
  it("reports missing configuration", async () => {
    plan.mockResolvedValue("free");
    delete process.env.FINNHUB_API_KEY;
    expect((await GET()).status).toBe(503);
  });
  it("reports provider failures without exposing the key", async () => {
    plan.mockResolvedValue("free");
    process.env.FINNHUB_API_KEY = "secret-test-key";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("secret-test-key")));
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("secret-test-key");
  });
  it("returns normalized earnings without exposing the key", async () => {
    plan.mockResolvedValue("free");
    process.env.FINNHUB_API_KEY = "secret-test-key";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ earningsCalendar: [] }))));
    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(JSON.parse(body).events).toEqual([]);
    expect(body).not.toContain("secret-test-key");
  });
});
