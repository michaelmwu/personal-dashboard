import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createWebServer } from "../../apps/web/server.mjs";
import { measures } from "../../packages/contracts/travel-growth.mjs";

for (const width of [390, 1240]) {
  test(`private growth review at ${width}px`, async ({ page }, info) => {
    const dir = await mkdtemp(join(tmpdir(), "moohq-growth-"));
    const growthPath = join(dir, "report.json");
    const server = createWebServer({
      growthPath,
      tailscaleAllowedLogins: "demo@example.com",
      tailscaleAllowedAppCapabilities: ""
    });
    const today = new Date("2026-12-21T10:00:00Z");
    const day = (n) => new Date(today.getTime() - n * 86400000).toISOString().slice(0, 10);
    const rows = Object.keys(measures).map((metric, i) => {
      const daily = Array.from({ length: 14 }, (_, n) =>
        Math.round((i + 2) * (n + 15 * Math.abs(Math.sin(1.7 * n + i))))
      );
      const sum = (ns) => ns.reduce((a, b) => a + b, 0);
      const through = day(
        metric.endsWith("active") ? 0 : /impressions|search_clicks/.test(metric) ? 4 : 1
      );
      if (i === 0) for (let n = 0; n < 14; n++) daily[n] = 300 + 3 * n + Number(n > 9);
      return {
        metric,
        through,
        current: i === 0 ? 22 : sum(daily.slice(7)),
        previous: i === 0 ? 18 : sum(daily.slice(0, 7)),
        last: through,
        daily
      };
    });
    try {
      await writeFile(
        growthPath,
        JSON.stringify({
          version: 1,
          asOf: day(0),
          rows,
          sources: { posthog: "ok", google: "ok", beehiiv: "ok", "edge.hub": "ok" }
        })
      );
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      await page.clock.setFixedTime(today);
      await page.setViewportSize({ width, height: 970 });
      await page.setExtraHTTPHeaders({ "Tailscale-User-Login": "demo@example.com" });
      await page.goto(`http://127.0.0.1:${server.address().port}/growth`);
      await expect(page.locator("#highlights article")).toHaveCount(4);
      await page.screenshot({ path: info.outputPath(`growth-${width}.png`) });
      await page.selectOption("#property", "fares");
      await expect(page.locator("details")).toHaveCount(1);
      await expect(page.getByText("Fare selections")).toBeVisible();
      expect(await page.evaluate(() => document.body.scrollWidth > innerWidth)).toBe(false);
      await writeFile(
        growthPath,
        JSON.stringify({
          version: 1,
          asOf: day(4),
          rows: rows.map((r) => ({
            ...r,
            current: null,
            previous: null,
            last: null,
            daily: Array(14).fill(null)
          })),
          sources: { posthog: "no_rows" }
        })
      );
      await page.reload();
      await expect(page.locator("#period")).toContainText("Stale report");
      await expect(page.locator("#highlights strong").first()).toHaveText("—");
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}
