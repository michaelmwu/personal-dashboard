// Only these dimensions and aggregate fields may cross the web boundary.
export const sites = {
  hub: "Travel With Moo",
  favorites: "DEM Flyers Favorites",
  blog: "DEM Flyers",
  newsletter: "Michael in Asia",
  flights: "MooFlights",
  fares: "Asia Premium Fares"
};
export const measures = {
  "newsletter.active": "Net subscribers",
  "favorites.map_opens": "Map opens",
  "flights.store_clicks": "Store clicks",
  "fares.source_clicks": "Fare source clicks",
  "favorites.map_requests": "Map requests",
  "favorites.suggestions": "Suggestions",
  "newsletter.article_clicks": "Article clicks",
  "newsletter.useful": "Marked useful",
  "newsletter.unsubscribes": "Unsubscribes",
  "newsletter.clicks": "Newsletter clicks",
  "fares.selections": "Fare selections",
  "extension.comparisons": "Successful comparisons",
  "account.sign_ins": "Sign-ins",
  "network.revenue_usd_cents": "Revenue",
  "network.cost_usd_cents": "Operating cost",
  "network.editor_minutes": "Editorial minutes",
  "network.errors": "Errors"
};
for (const site of Object.keys(sites)) {
  Object.assign(measures, {
    [`${site}.visits`]: "Visits",
    [`${site}.search_clicks`]: "Search clicks",
    [`${site}.impressions`]: "Search impressions",
    [`${site}.referrals`]: "Owned referrals"
  });
  if (site !== "newsletter") measures[`${site}.signups`] = "Attributed signups";
}

function date(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error("Invalid report date");
  return value;
}

function count(value) {
  if (value !== null && !Number.isSafeInteger(value)) throw Error("Invalid report count");
  return value;
}

export function growthReport(data) {
  if (
    data.version !== 1 ||
    !Array.isArray(data.rows) ||
    data.rows.length > Object.keys(measures).length
  )
    throw Error("Invalid report");
  const seen = new Set();
  const rows = data.rows.map((r) => {
    if (
      !Object.hasOwn(measures, r.metric) ||
      seen.has(r.metric) ||
      !Array.isArray(r.daily) ||
      r.daily.length !== 14
    )
      throw Error("Invalid metric");
    seen.add(r.metric);
    return {
      metric: r.metric,
      current: count(r.current),
      previous: count(r.previous),
      through: date(r.through),
      last: r.last === null ? null : date(r.last),
      daily: r.daily.map(count),
      alert: r.alert === true
    };
  });
  const sources = {};
  for (const key of [
    "posthog",
    "beehiiv",
    "google",
    ...Object.keys(sites).flatMap((site) => [`search.${site}`, `edge.${site}`])
  ]) {
    const state = data.sources?.[key];
    if (
      typeof state === "string" &&
      /^(ok|failed|no_rows|unavailable|unconfigured|http_\d{3})$/.test(state)
    )
      sources[key] = state;
  }
  return { version: 1, asOf: date(data.asOf), rows, sources, sites, measures };
}
