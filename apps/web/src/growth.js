const get = (id) => document.getElementById(id);
const el = (tag, text = "", cls = "") => {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = cls;
  return node;
};
function format(value, metric) {
  if (value === null) return "—";
  if (metric.endsWith("_cents"))
    return (value / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  return value.toLocaleString("en-US");
}
function delta(row) {
  if (row.current === null || row.previous === null) return "—";
  const change = row.current - row.previous;
  return (change > 0 ? "+" : "") + format(change, row.metric);
}
function chart(row) {
  const graph = el("div", "", "trend");
  const ceiling = Math.max(1, ...row.daily);
  graph.setAttribute("aria-hidden", "true");
  for (const n of row.daily) {
    const bar = el("span", "", n === null ? "missing" : "");
    bar.style.height = n === null ? "4px" : `${Math.max(2, Math.round((n * 100) / ceiling))}%`;
    graph.append(bar);
  }
  return graph;
}
function render({ asOf, rows, sources, sites, measures }) {
  const age = Date.now() - Date.parse(asOf);
  const period = get("period");
  period.textContent =
    "Report " +
    asOf +
    "  ·  Seven days vs the previous seven  ·  " +
    rows.filter((r) => r.current !== null).length +
    " of " +
    rows.length +
    " metrics available";
  if (age >= 2 * 86400000 || age < 0) {
    period.className = "warning";
    period.textContent += "  ·  Stale report. Check the daily refresh.";
  }
  const names = {
    ...sites,
    extension: "MooFlights extension",
    account: "Moo Account",
    network: "Network"
  };
  for (const [id, name] of Object.entries(names)) get("property").add(new Option(name, id));
  const byKey = new Map(rows.map((r) => [r.metric, r]));
  for (const key of [
    "newsletter.active",
    "favorites.map_opens",
    "flights.store_clicks",
    "fares.source_clicks"
  ]) {
    const row = byKey.get(key);
    if (!row) continue;
    const card = el("article");
    card.append(
      el("div", measures[key]),
      el("strong", format(row.current, key)),
      chart(row),
      el(
        "small",
        row.previous === null ? "Awaiting baseline" : `Previous week  ${format(row.previous, key)}`
      )
    );
    get("highlights").append(card);
  }
  function refresh() {
    const target = get("metrics");
    target.replaceChildren();
    const heading = el("div", "", "line labels");
    for (const label of ["Measure", "Through", "7 days", "Prior", "Change"])
      heading.append(el("span", label));
    target.append(heading);
    for (const [site, name] of Object.entries(names)) {
      if (get("property").value && get("property").value !== site) continue;
      const items = rows.filter((r) => r.metric.startsWith(`${site}.`));
      if (!items.length) continue;
      const group = el("details");
      group.open = !!get("property").value || site === "favorites";
      const title = el("summary", name);
      title.append(
        el("small", `${items.filter((r) => r.current !== null).length} / ${items.length} ready`)
      );
      group.append(title);
      for (const row of items) {
        const line = el("div", "", "line");
        const label = el("span", measures[row.metric]);
        label.append(el("small", row.last ? `Last observed ${row.last}` : "No observations"));
        line.append(
          label,
          el("span", row.through),
          el("b", format(row.current, row.metric)),
          el("span", format(row.previous, row.metric)),
          el("span", delta(row), row.alert ? "flag" : "")
        );
        group.append(line);
      }
      target.append(group);
    }
  }
  get("property").onchange = refresh;
  refresh();
  for (const [key, state] of Object.entries(sources)) {
    const [provider, site] = key.split(".");
    const label = {
      google: "Search Console",
      search: "Search Console",
      edge: "Cloudflare",
      posthog: "PostHog",
      beehiiv: "beehiiv"
    }[provider];
    get("coverage").append(
      el(
        "span",
        `${(site ? `${names[site]} · ` : "") + label} · ${state.replaceAll("_", " ")}`,
        state === "ok" ? "ready" : ""
      )
    );
  }
  get("results").hidden = false;
}
fetch("/api/travel-growth", { cache: "no-store" })
  .then((r) => {
    if (!r.ok) throw Error();
    return r.json();
  })
  .then(render)
  .catch(() => {
    get("period").textContent =
      "Report unavailable. Check private dashboard access and the latest Loop refresh.";
  });
