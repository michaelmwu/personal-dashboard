import { randomUUID } from "node:crypto";

const origin = "https://sentry.travelwithmoo.com";
const errorTypes = new Map([
  ["api", "Dashboard API failure"],
  ["webProxy", "Dashboard web proxy failure"],
  ["emailGateway", "Dashboard email gateway failure"],
  ["browserError", "Dashboard browser exception"],
  ["browserRejection", "Dashboard browser unhandled rejection"],
  ["verification", "Dashboard synthetic verification"]
]);

function ingestConfig(dsn) {
  try {
    const url = new URL(dsn);
    if (
      url.origin !== origin ||
      !/^[a-f0-9]{32}$/i.test(url.username) ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/[1-9]\d*\/?$/.test(url.pathname)
    ) {
      return null;
    }
    const project = url.pathname.replaceAll("/", "");
    return {
      endpoint: `${origin}/api/${project}/envelope/`,
      auth: `Sentry sentry_version=7, sentry_key=${url.username}`
    };
  } catch {
    return null;
  }
}

export function createErrorReporter(dsn, { fetchImpl = fetch } = {}) {
  const config = ingestConfig(dsn);
  let nextCaptureAt = 0;

  return {
    enabled: Boolean(config),
    async capture(category) {
      const type = errorTypes.get(category);
      const now = Date.now();
      if (!config || !type || now < nextCaptureAt) return null;
      nextCaptureAt = now + 5_000;

      // Build events from fixed categories. No exception or request object enters the envelope.
      const eventId = randomUUID().replaceAll("-", "");
      const event = {
        event_id: eventId,
        timestamp: now / 1000,
        platform: "javascript",
        level: "error",
        exception: { values: [{ type }] },
        fingerprint: [category]
      };

      try {
        const response = await fetchImpl(config.endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-sentry-envelope",
            "X-Sentry-Auth": config.auth
          },
          body: [
            JSON.stringify({ event_id: eventId }),
            JSON.stringify({ type: "event" }),
            JSON.stringify(event)
          ].join("\n"),
          redirect: "error",
          signal: AbortSignal.timeout(3_000)
        });
        if (response.status === 429) {
          const retryAfter = Number(response.headers.get("Retry-After"));
          nextCaptureAt = Date.now() + (retryAfter > 0 ? retryAfter * 1000 : 60_000);
        }
        await response.body?.cancel();
        return response.ok ? eventId : null;
      } catch {
        return null;
      }
    }
  };
}
