import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { createWebServer } from "../apps/web/server.mjs";
import { createErrorReporter } from "../packages/diagnostics/sentry.mjs";

function mockIngest() {
  const config = new URL("https://sentry.travelwithmoo.com/123");
  config.username = randomUUID().replaceAll("-", "");
  const requests = [];
  const reporter = createErrorReporter(config.href, {
    fetchImpl: async (url, options) => {
      requests.push({ url, ...options });
      return new Response(null, { status: 200 });
    }
  });
  return { reporter, requests };
}

async function withWeb(options, run) {
  const web = createWebServer({
    tailscaleAllowedLogins: "",
    tailscaleAllowedAppCapabilities: "",
    ...options
  });
  await new Promise((resolve) => web.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${web.address().port}`);
  } finally {
    web.closeAllConnections();
    await new Promise((resolve) => web.close(resolve));
  }
}

function assertEnvelope(request, category, type) {
  expect(request.url).toBe("https://sentry.travelwithmoo.com/api/123/envelope/");
  expect(Object.keys(request.headers)).toEqual(["Content-Type", "X-Sentry-Auth"]);
  expect(request.redirect).toBe("error");
  const [header, item, event] = request.body.split("\n").map((line) => JSON.parse(line));
  expect(header).toEqual({ event_id: expect.stringMatching(/^[a-f0-9]{32}$/) });
  expect(item).toEqual({ type: "event" });
  expect(event).toEqual({
    event_id: header.event_id,
    timestamp: expect.any(Number),
    platform: "javascript",
    level: "error",
    exception: { values: [{ type }] },
    fingerprint: [category]
  });
}

test("web proxy reports a synthetic upstream failure with fixed metadata", async () => {
  const { reporter, requests } = mockIngest();
  await withWeb({ errorReporter: reporter, proxyBaseUrl: "http://127.0.0.1:1" }, async (url) => {
    const response = await fetch(`${url}/api/private?input=synthetic-private-data`, {
      headers: { Authorization: "Bearer synthetic-credential", Cookie: "user=synthetic-user" }
    });
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("Bad gateway");
    expect(requests).toHaveLength(1);
    assertEnvelope(requests[0], "webProxy", "Dashboard web proxy failure");
  });
});

test("browser relay rejects GPC, cross-site and arbitrary categories and sends only fixed metadata", async () => {
  const { reporter, requests } = mockIngest();
  await withWeb({ browserReporter: reporter }, async (url) => {
    const config = await fetch(`${url}/config.json`);
    expect(await config.json()).toEqual({ apiBaseUrl: "", browserDiagnostics: true });
    const gpcConfig = await fetch(`${url}/config.json`, { headers: { "Sec-GPC": "1" } });
    expect(await gpcConfig.json()).toEqual({ apiBaseUrl: "" });

    const relay = (headers) =>
      fetch(`${url}/diagnostics/error?input=synthetic-private-data`, {
        method: "POST",
        headers: { "X-Dashboard-Diagnostic": "browserError", ...headers }
      });
    expect((await relay({ "Sec-Fetch-Site": "cross-site" })).status).toBe(404);
    expect((await relay({ "Sec-Fetch-Site": "same-origin", "Sec-GPC": "1" })).status).toBe(404);
    expect(
      (await relay({ "Sec-Fetch-Site": "same-origin", "X-Dashboard-Diagnostic": "private" })).status
    ).toBe(404);
    expect(requests).toHaveLength(0);
    expect(
      (
        await relay({
          "Sec-Fetch-Site": "same-origin",
          Referer: "https://dashboard.example/private",
          Cookie: "user=synthetic-user"
        })
      ).status
    ).toBe(204);
    expect(requests).toHaveLength(1);
    assertEnvelope(requests[0], "browserError", "Dashboard browser exception");
  });
});

test("missing and invalid DSNs disable reporting independently", async () => {
  const fetchImpl = () => {
    throw new Error("disabled reporters must not send");
  };
  for (const input of [undefined, "", "https://other.example/123"]) {
    const reporter = createErrorReporter(input, { fetchImpl });
    expect(reporter.enabled).toBe(false);
    expect(await reporter.capture("api")).toBeNull();
  }

  const disabled = createErrorReporter("");
  await withWeb({ browserReporter: disabled }, async (url) => {
    const config = await fetch(`${url}/config.json`);
    expect(await config.json()).toEqual({ apiBaseUrl: "" });
    const relay = await fetch(`${url}/diagnostics/error`, {
      method: "POST",
      headers: { "Sec-Fetch-Site": "same-origin", "X-Dashboard-Diagnostic": "browserError" }
    });
    expect(relay.status).toBe(404);
  });
});
