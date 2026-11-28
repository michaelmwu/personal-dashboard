import { expect, test } from "bun:test";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createApiServer } from "../apps/api/server.mjs";
import { createWebServer } from "../apps/web/server.mjs";
import { TRAVEL_RESERVATION_INGEST_PATH } from "../packages/contracts/travel-reservation.mjs";
import { hotelReservationIsWatchable } from "../packages/integrations/hotel-rates.mjs";

const token = "test-reservation-token";
const hotel = {
  version: 1,
  type: "hotel",
  provider: "hyatt",
  bookingKey: "EXAMPLE123",
  status: "confirmed",
  sourceMessageId: "initial-hotel",
  sourceReceivedAt: "2026-11-28T00:00:00Z",
  property: "Example Tokyo Hotel",
  checkIn: "2026-12-02",
  checkOut: "2026-12-05"
};
const flight = {
  version: 1,
  type: "flight",
  provider: "ana",
  bookingKey: "ABC123",
  status: "confirmed",
  sourceMessageId: "initial-flight",
  sourceReceivedAt: "2026-11-28T00:00:00Z",
  segments: [
    {
      origin: "HND",
      destination: "SFO",
      flightNumber: "NH108",
      departureAt: "2026-12-01T22:55:00+09:00",
      arrivalAt: "2026-12-01T15:20:00-08:00"
    },
    {
      origin: "SFO",
      destination: "SEA",
      flightNumber: "UA1234",
      departureAt: "2026-12-01T18:00:00-08:00",
      arrivalAt: "2026-12-01T20:20:00-08:00"
    }
  ]
};

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

function close(server) {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
}

function localRequest(url, { method = "GET", headers, chunks = [] } = {}) {
  return new Promise((resolve, reject) => {
    const outbound = request(url, { method, agent: false, headers }, async (response) => {
      try {
        const parts = [];
        for await (const chunk of response) parts.push(chunk);
        const raw = Buffer.concat(parts).toString("utf8");
        resolve({ status: response.statusCode, json: () => (raw ? JSON.parse(raw) : null) });
      } catch (error) {
        reject(error);
      }
    });
    outbound.on("error", reject);
    for (const chunk of chunks) outbound.write(chunk);
    outbound.end();
  });
}

function post(baseUrl, body, authorization = token, contentType = "application/json") {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  return localRequest(baseUrl + TRAVEL_RESERVATION_INGEST_PATH, {
    method: "POST",
    headers: {
      "Content-Type": contentType,
      "Content-Length": Buffer.byteLength(payload),
      ...(authorization ? { Authorization: `Bearer ${authorization}` } : {})
    },
    chunks: [payload]
  });
}

function postOversizedStream(baseUrl) {
  return localRequest(baseUrl + TRAVEL_RESERVATION_INGEST_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    chunks: [" ".repeat(8192), " ".repeat(8193)]
  });
}

async function startIsolatedApi(storePath) {
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
      import { createApiServer } from "./apps/api/server.mjs";
      const server = createApiServer();
      server.listen(0, "127.0.0.1", () => console.log(server.address().port));
    `
    ],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        ...process.env,
        DASHBOARD_DATA_FILE: storePath,
        PERSONAL_DASHBOARD_API_TOKEN: "dashboard-token",
        TRAVEL_RESERVATION_INGEST_TOKEN: token
      },
      stdout: "pipe",
      stderr: "inherit"
    }
  );
  const reader = child.stdout.getReader();
  try {
    const { value } = await reader.read();
    const port = Number(new TextDecoder().decode(value).trim());
    if (!port) throw new Error("Isolated dashboard API did not report its port.");
    return { child, base: `http://127.0.0.1:${port}` };
  } catch (error) {
    child.kill();
    await child.exited;
    throw error;
  } finally {
    reader.releaseLock();
  }
}

test("authenticated local imports survive retries, changes, and out-of-order cancellations", async () => {
  const directory = await mkdtemp(join(tmpdir(), "travel-ingest-test-"));
  const storePath = join(directory, "dashboard.json");
  let child;
  let web;
  try {
    const api = await startIsolatedApi(storePath);
    child = api.child;
    web = createWebServer({ proxyBaseUrl: api.base });
    const webBase = await listen(web);
    expect((await post(webBase, hotel)).status).toBe(404);
    expect((await post(api.base, hotel, "")).status).toBe(401);
    expect((await post(api.base, hotel, "dashboard-token")).status).toBe(401);
    expect((await post(api.base, hotel, token, "text/plain")).status).toBe(415);
    expect((await localRequest(api.base + TRAVEL_RESERVATION_INGEST_PATH)).status).toBe(405);
    for (const payload of [
      "{malformed",
      { ...hotel, body: "raw private email" },
      { ...hotel, checkIn: "2026-11-31" },
      { ...hotel, property: "Hotel\nraw email" },
      { ...flight, segments: [...flight.segments].reverse() },
      { ...flight, segments: [{ ...flight.segments[0], email: "raw content" }] }
    ]) {
      expect((await post(api.base, payload)).status).toBe(400);
    }
    expect((await post(api.base, " ".repeat(16 * 1024 + 1))).status).toBe(413);
    expect((await postOversizedStream(api.base)).status).toBe(413);
    expect(await Bun.file(storePath).exists()).toBe(false);

    const importedHotels = await Promise.all([post(api.base, hotel), post(api.base, hotel)]);
    const receipts = importedHotels.map((response) => response.json());
    expect(importedHotels.map(({ status }) => status).sort(), JSON.stringify(receipts)).toEqual([
      200, 201
    ]);
    expect(receipts.map(({ outcome }) => outcome).sort()).toEqual(["created", "duplicate"]);
    const hotelId = receipts[0].reservationId;
    expect(receipts[1].reservationId).toBe(hotelId);
    const firstFlight = await post(api.base, flight);
    expect(firstFlight.status).toBe(201);
    const { reservationId: flightId } = firstFlight.json();

    const change = {
      ...hotel,
      sourceMessageId: "changed-hotel",
      sourceReceivedAt: "2026-11-29T01:23:45Z",
      checkOut: "2026-12-06"
    };
    const changedHotel = await post(api.base, change);
    expect(changedHotel.json()).toEqual({ reservationId: hotelId, outcome: "updated" });
    const snapshot = await readFile(storePath, "utf8");
    const conflict = await post(api.base, { ...change, checkOut: "2026-12-07" });
    expect(conflict.status).toBe(409);
    expect(conflict.json()).toEqual({ reservationId: hotelId, outcome: "conflict" });
    expect((await post(api.base, hotel)).json()).toEqual({
      reservationId: hotelId,
      outcome: "stale"
    });
    expect(await readFile(storePath, "utf8")).toBe(snapshot);

    const { segments, ...flightIdentity } = flight;
    const cancel = {
      ...flightIdentity,
      status: "cancelled",
      sourceMessageId: "cancelled-flight",
      sourceReceivedAt: "2026-11-30T00:00:00Z"
    };
    expect((await post(api.base, cancel)).json()).toEqual({
      reservationId: flightId,
      outcome: "updated"
    });
    const cancellationFirst = await post(api.base, { ...cancel, bookingKey: "XYZ789" });
    expect(cancellationFirst.status).toBe(201);
    const { reservationId: tombstoneId } = cancellationFirst.json();
    expect((await post(api.base, { ...flight, bookingKey: "XYZ789" })).json()).toEqual({
      reservationId: tombstoneId,
      outcome: "stale"
    });

    const response = await localRequest(`${api.base}/api/travel`);
    expect(response.status).toBe(200);
    const { reservations } = response.json();
    const importedHotel = reservations.find(({ id }) => id === hotelId);
    expect(importedHotel).toMatchObject({
      source: "codex-gmail",
      checkIn: hotel.checkIn,
      checkOut: change.checkOut
    });
    expect(reservations.find(({ id }) => id === flightId)).toMatchObject({
      status: "cancelled",
      segments
    });
    expect(reservations.find(({ id }) => id === tombstoneId)).toMatchObject({
      status: "cancelled",
      title: "Flight reservation"
    });
    expect(hotelReservationIsWatchable({ ...importedHotel, paidRate: 200 })).toBe(false);
    expect(hotelReservationIsWatchable({ ...importedHotel, source: "manual", paidRate: 200 })).toBe(
      true
    );
    expect(await readFile(storePath, "utf8")).not.toContain(hotel.bookingKey);
  } finally {
    if (web) await close(web);
    if (child) {
      child.kill();
      await child.exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  "",
  "op://test/Travel/api_token"
])("reservation ingest is disabled without its resolved credential (%s)", async (travelReservationIngestToken) => {
  const server = createApiServer({ apiToken: token, travelReservationIngestToken });
  const base = await listen(server);
  try {
    expect((await post(base, hotel, travelReservationIngestToken || token)).status).toBe(503);
  } finally {
    await close(server);
  }
});
