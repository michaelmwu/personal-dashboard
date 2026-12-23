import { expect, test } from "bun:test";
import { createWebServer } from "../apps/web/server.mjs";
import { growthReport } from "../packages/contracts/travel-growth.mjs";

const row = {
  metric: "favorites.map_opens",
  current: 0,
  previous: null,
  last: null,
  through: "2026-12-20",
  daily: Array(14).fill(null)
};
const report = {
  version: 1,
  asOf: "2026-12-21",
  rows: [row],
  sources: { posthog: "ok", unknown: "hidden" },
  secret: "private"
};
test("growth report selects aggregate fields and rejects unknown dimensions", () => {
  expect(JSON.stringify(growthReport(report))).not.toContain("private");
  expect(growthReport(report).sources).toEqual({ posthog: "ok" });
  for (const patch of [{ metric: "raw_query" }, { current: "user" }, { daily: [1] }]) {
    expect(() => growthReport({ ...report, rows: [{ ...row, ...patch }] })).toThrow();
  }
});
test("growth API fails closed without access configuration and never proxies missing data", async () => {
  for (const login of ["", "demo@example.com"]) {
    const server = createWebServer({
      tailscaleAllowedLogins: login,
      tailscaleAllowedAppCapabilities: "",
      growthPath: "/missing/report.json"
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${server.address().port}/api/travel-growth`;
      expect((await fetch(url)).status).toBe(403);
      const r = await fetch(url, { headers: { "Tailscale-User-Login": "demo@example.com" } });
      expect(r.status).toBe(login ? 503 : 403);
      expect(r.headers.get("cache-control")).toContain("no-store");
    } finally {
      server.close();
    }
  }
});
