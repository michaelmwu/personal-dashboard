import { createHash } from "node:crypto";

export const TRAVEL_RESERVATION_INGEST_PATH = "/api/travel/reservations/ingest";
export const TRAVEL_RESERVATION_IMPORT_SOURCE = "codex-gmail";

const envelopeKeys = [
  "version",
  "type",
  "provider",
  "bookingKey",
  "status",
  "sourceMessageId",
  "sourceReceivedAt"
];
const hotelKeys = ["property", "checkIn", "checkOut"];
const segmentKeys = ["origin", "destination", "flightNumber", "departureAt", "arrivalAt"];

export class TravelReservationValidationError extends Error {}

function validate(condition, message) {
  if (!condition) throw new TravelReservationValidationError(message);
}

function onlyKeys(value, keys, name) {
  validate(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((key) => keys.includes(key)),
    `${name} must be an object with only supported fields.`
  );
}

function field(value, name, pattern) {
  validate(typeof value === "string" && pattern.test(value), `${name} is invalid.`);
  return value;
}

function calendarDate(value, name) {
  field(value, name, /^\d{4}-\d{2}-\d{2}$/);
  const timestamp = Date.parse(value);
  validate(
    Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value,
    `${name} is invalid.`
  );
  return value;
}

function timestamp(value, name) {
  field(
    value,
    name,
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/
  );
  calendarDate(value.slice(0, 10), name);
  return Date.parse(value);
}

function hotelDetails(payload) {
  const title = field(payload.property, "property", /^[^\p{Cc}]{1,160}$/u).trim();
  validate(title.length > 0, "property is invalid.");
  const checkIn = calendarDate(payload.checkIn, "checkIn");
  const checkOut = calendarDate(payload.checkOut, "checkOut");
  validate(checkIn < checkOut, "checkOut must follow checkIn.");
  return { title, property: title, checkIn, checkOut, dates: `${checkIn} to ${checkOut}` };
}

function flightDetails({ segments }) {
  validate(
    Array.isArray(segments) && segments.length >= 1 && segments.length <= 20,
    "segments must contain between 1 and 20 flights."
  );
  let previousArrival = -Infinity;
  const flights = segments.map((segment) => {
    onlyKeys(segment, segmentKeys, "segment");
    const origin = field(segment.origin, "origin", /^[A-Z]{3}$/);
    const destination = field(segment.destination, "destination", /^[A-Z]{3}$/);
    const flightNumber = field(
      segment.flightNumber,
      "flightNumber",
      /^[A-Z0-9]{2,3} ?\d{1,4}[A-Z]?$/
    );
    const { departureAt, arrivalAt } = segment;
    const departure = timestamp(departureAt, "departureAt");
    const arrival = timestamp(arrivalAt, "arrivalAt");
    validate(
      departure >= previousArrival && arrival > departure,
      "Flight times must be in itinerary order."
    );
    previousArrival = arrival;
    return {
      origin,
      destination,
      flightNumber: flightNumber.replace(" ", ""),
      departureAt,
      arrivalAt
    };
  });
  const first = flights[0];
  const last = flights.at(-1);
  const firstDate = first.departureAt.slice(0, 10);
  const lastDate = last.arrivalAt.slice(0, 10);
  const route = flights.map(({ origin, destination }) => `${origin} → ${destination}`).join(" · ");
  return {
    title: route,
    dates: firstDate === lastDate ? firstDate : `${firstDate} to ${lastDate}`,
    segments: flights
  };
}

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function normalizeTravelReservationImport(payload) {
  onlyKeys(payload, [...envelopeKeys, ...hotelKeys, "segments"], "Reservation");
  const { version, type, status } = payload;
  validate(version === 1, "version must be 1.");
  validate(type === "hotel" || type === "flight", "type must be hotel or flight.");
  validate(
    status === "confirmed" || status === "cancelled",
    "status must be confirmed or cancelled."
  );
  const detailKeys = type === "hotel" ? hotelKeys : ["segments"];
  onlyKeys(payload, [...envelopeKeys, ...detailKeys], "Reservation");
  const provider = field(payload.provider, "provider", /^[a-z0-9][a-z0-9-]{0,79}$/i).toLowerCase();
  const bookingKey = field(
    payload.bookingKey,
    "bookingKey",
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
  ).toUpperCase();
  const sourceMessageId = field(
    payload.sourceMessageId,
    "sourceMessageId",
    /^[A-Za-z0-9_-]{1,128}$/
  );
  const sourceReceivedAt = timestamp(payload.sourceReceivedAt, "sourceReceivedAt");
  const hasDetails =
    status === "confirmed" || detailKeys.some((key) => Object.hasOwn(payload, key));
  const details = hasDetails
    ? type === "hotel"
      ? hotelDetails(payload)
      : flightDetails(payload)
    : {};
  const reservation = {
    id: `codex_gmail_${digest([type, provider, bookingKey])}`,
    type,
    provider,
    source: TRAVEL_RESERVATION_IMPORT_SOURCE,
    status,
    ...details,
    sourceReceivedAt,
    sourceMessageId
  };
  return { ...reservation, sourceEventDigest: digest(reservation) };
}
