/* NCAA Attendance Tracker UI. Attendance comes from /api/season and /api/school.
   Business headlines load separately from /api/school/{slug}/business-news.
   Power football valuations load from /api/valuations.
   Men's basketball valuations load from /api/basketball/valuations.
   Football revenue loads from /api/revenue/{slug} when a school page opens.
   Football-versus-basketball fill loads from /api/analysis/sport-lean. */

const view = document.querySelector("#view");
const banner = document.querySelector("#banner");
const seasonLabel = document.querySelector("#season-label");

let payload = null;
let footballError = null;
let schoolsBySlug = {};
let charts = [];
let historyToken = 0;
let newsToken = 0;
let growthToken = 0;
const businessNewsBySlug = new Map();
const seasonPayloads = new Map();
const filters = {
  query: "",
  tier: "all",
  sort: "ap",
  span: 1,
  grouping: "conference",
  view: "table",
  conference: "all",
  boardSort: "fill",
  boardDir: "desc",
};
const valuationView = { sort: "valuation", conference: "all" };
let valuationsPayload = null;
let valuationsToken = 0;
const revenueBySlug = new Map();
const revenueInflight = new Set();

const motionApi = window.Motion || null;
const reduceMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
const countedStats = new Set();
let motionFromRender = false;
let lastMotionKey = "";
let lastShellKey = "";
let valuationReorder = false;
const scrollByPage = new Map();
let lastPage = "";
let traversing = false;

// A new page opens at the top; back/forward returns to where that page was left.
// Browsers without the Navigation API open every page at the top.
history.scrollRestoration = "manual";
if (window.navigation) {
  window.navigation.addEventListener("navigate", (event) => {
    traversing = event.navigationType === "traverse";
  });
}

const VALUATION_CONFERENCES = [
  ["all", "All"],
  ["SEC", "SEC"],
  ["Big Ten", "Big Ten"],
  ["Big 12", "Big 12"],
  ["ACC", "ACC"],
  ["Independent", "Independent"],
];

const RANGE_LAST = "last";
const RANGE_OPTIONS = [
  [1, "This season"],
  [RANGE_LAST, "Last season"],
  [5, "Last 5 seasons"],
  [10, "Last 10 seasons"],
];

// One chart look on every page: Plex type, muted axis text, hairline grid, ink tooltips.
// The hex values mirror the --ink-soft, --line, --line-strong and --ink tokens in styles.css.
if (window.Chart) {
  Object.assign(Chart.defaults, { color: "#64748b", borderColor: "#e2e8f0" });
  Object.assign(Chart.defaults.font, { family: '"Inter", "IBM Plex Sans", "Segoe UI", system-ui, sans-serif', size: 12 });
  Chart.defaults.scale.border.color = "#cbd5e1";
  Object.assign(Chart.defaults.plugins.tooltip, {
    backgroundColor: "#0f172a",
    padding: 10,
    cornerRadius: 2,
    displayColors: false,
    titleFont: { weight: "600" },
  });
}
const compactNumber = new Intl.NumberFormat("en-US", { notation: "compact" });

document.addEventListener("DOMContentLoaded", boot);
window.addEventListener("hashchange", render);

async function boot() {
  try {
    const response = await fetch("/api/season");
    const body = await response.json();
    if (!response.ok || body.error) {
      footballError = body.message || "The season could not be loaded.";
    } else {
      payload = body;
      schoolsBySlug = Object.fromEntries(payload.schools.map((school) => [school.slug, school]));
    }
  } catch (_error) {
    footballError = "The season could not be loaded. If you are serving the site, check that it is still running.";
  }
  render();
}

function pollLabel(meta) {
  if (meta.public_poll === "CFP") {
    const week = meta.public_week ? `week ${meta.public_week}` : "latest release";
    return `CFP rankings, ${week}`;
  }
  if (meta.ap_week) {
    return `AP Top 25, week ${meta.ap_week}${meta.ap_season_type === "postseason" ? " postseason" : ""}`;
  }
  return meta.rank_note || "AP poll not in this cache";
}

function publicRankLabel(school) {
  if (!school) return null;
  if (school.public_poll === "CFP") {
    return school.public_rank != null ? `CFP ${school.public_rank}` : null;
  }
  const rank = school.public_rank != null ? school.public_rank : school.ap_rank;
  return rank != null ? `AP ${rank}` : null;
}

function rankPill(school, withId) {
  const label = publicRankLabel(school);
  const props = {
    class: label ? "pill rank" : "pill unranked",
    text: label || "Unranked",
  };
  if (withId) props.id = "public-rank-pill";
  return h("span", props);
}

function applyChrome() {
  const meta = payload.meta;
  const poll = pollLabel(meta);
  const source = meta.synthetic ? "Sample data" : "College Football Data";
  seasonLabel.textContent = `${meta.season} · ${source === "Sample data" ? "Sample" : "CFBD"}`;
  seasonLabel.title = `${meta.season} season · ${poll} · ${source}`;
  document.title = `NCAA Attendance Tracker · ${meta.season}`;
  if (meta.banner) {
    banner.hidden = false;
    fill(banner,
      h("strong", { text: "Sample data. " }),
      document.createTextNode(meta.banner)
    );
  } else {
    banner.hidden = true;
    banner.replaceChildren();
  }
}

function render() {
  const route = currentRoute();
  if (route.name === "basketball" || route.name === "basketball-school" || route.name === "basketball-valuations") {
    if (route.name === "basketball-valuations") renderBasketballValuations();
    else renderBasketballRoute(route);
    return;
  }
  applySportChrome("football");
  if (!payload) {
    if (footballError) renderError(footballError);
    return;
  }
  applyChrome();
  destroyCharts();
  setNav(route.name === "school" ? "home" : route.name);
  const page = route.name === "school" ? `school:${route.slug}` : route.name;
  const pageChanged = lastPage && page !== lastPage;
  if (pageChanged) scrollByPage.set(lastPage, window.scrollY);
  lastPage = page;
  const shellKey = motionShellKey(route);
  const motionKey = motionViewKey(route);
  const shellChanged = shellKey !== lastShellKey;
  const viewChanged = motionKey !== lastMotionKey;
  lastShellKey = shellKey;
  lastMotionKey = motionKey;
  motionFromRender = true;
  try {
    if (route.name === "analysis") renderAnalysis();
    else if (route.name === "valuations") renderValuations();
    else if (route.name === "school") renderSchool(route.slug, route.view);
    else renderHome();
  } finally {
    motionFromRender = false;
  }
  if (pageChanged) window.scrollTo({ top: traversing ? scrollByPage.get(page) || 0 : 0, behavior: "instant" });
  if (shellChanged) motionSwap(view);
  else if (viewChanged) {
    motionSwap(document.getElementById("school-body"));
    motionSwap(document.getElementById("season-pins"));
  }
  if (shellChanged || viewChanged || route.name === "home") motionLists(view, !(shellChanged || viewChanged));
  motionCounts(view);
  view.focus({ preventScroll: true });
}

function currentRoute() {
  const hash = decodeURIComponent((location.hash || "#/").replace(/^#/, ""));
  const path = hash.split("?")[0].replace(/\/+$/, "") || "/";
  if (path === "/basketball/valuations") return { name: "basketball-valuations" };
  if (path === "/basketball") return { name: "basketball", season: null };
  let basketball = path.match(/^\/basketball\/(\d{4})$/);
  if (basketball) return { name: "basketball", season: Number(basketball[1]) };
  basketball = path.match(/^\/basketball\/schools\/([^/]+)\/(\d{4})$/);
  if (basketball) {
    return { name: "basketball-school", slug: basketball[1], season: Number(basketball[2]) };
  }
  basketball = path.match(/^\/basketball\/schools\/([^/]+)$/);
  if (basketball) return { name: "basketball-school", slug: basketball[1], season: null };
  if (path === "/analysis") return { name: "analysis" };
  if (path === "/valuations") return { name: "valuations" };
  const match = path.match(/^\/schools\/([^/]+)/);
  if (match) {
    const rest = hash.slice(match[0].length).replace(/\/+$/, "");
    const pageView = rest === "/revenue" ? "revenue" : "attendance";
    return {
      name: "school",
      slug: match[1],
      view: pageView,
    };
  }
  return { name: "home" };
}

function setNav(name) {
  document.querySelectorAll("[data-nav]").forEach((link) => {
    if (link.dataset.nav === name) {
      link.setAttribute("aria-current", "page");
      // On phones the tab strip scrolls sideways; keep the current tab in view.
      link.parentElement.scrollLeft = link.offsetLeft - 16;
    } else link.removeAttribute("aria-current");
  });
}

function renderHome() {
  const meta = payload.meta;
  const visible = footballVisibleSchools();
  const conferences = footballConferenceOptions();
  fill(view,
    kpiStrip(visible, { fill: true }),
    footballFilterBar(conferences, meta),
    visible.length
      ? (filters.view === "cards" ? footballCardsView(visible) : footballTableView(visible))
      : h("p", { class: "empty", text: "No schools match that search." }),
    h("p", { class: "count-line", text: `${visible.length} of ${meta.team_count} schools in the ${meta.season} cache. A dash means no reported figure.` })
  );
  if (!motionFromRender) {
    motionLists(view, true);
    motionCounts(view);
  }
}

function footballVisibleSchools() {
  const query = filters.query.trim().toLowerCase();
  return payload.schools
    .filter((school) => filters.tier === "all" || school.tier === filters.tier)
    .filter((school) => filters.conference === "all" || school.conference === filters.conference)
    .filter((school) => !query || schoolMatches(school, query));
}

function footballConferenceOptions() {
  const names = [];
  payload.schools.forEach((school) => {
    if (school.conference && !names.includes(school.conference)) names.push(school.conference);
  });
  names.sort((a, b) => a.localeCompare(b));
  return [["all", "All conferences"], ...names.map((name) => [name, name])];
}

function footballFilterBar(conferences, meta) {
  return h("div", { class: "filter-bar" }, [
    h("input", {
      class: "search",
      type: "search",
      placeholder: "Search school, stadium, conference",
      value: filters.query,
      "aria-label": "Search school, stadium, or conference",
      oninput: (event) => {
        filters.query = event.target.value;
        renderHome();
        restoreSearchFocus();
      },
    }),
    segment("Tier", [
      ["all", "All"],
      ["Power 4", "Power 4"],
      ["Group of 5", "Group of 5"],
    ], filters.tier, (value) => {
      filters.tier = value;
      render();
    }),
    conferenceSelect(conferences, filters.conference, (value) => {
      filters.conference = value;
      render();
    }),
    segment("Grouping", [
      ["conference", "By Conference"],
      ["national", "National Rank"],
    ], filters.grouping, (value) => {
      filters.grouping = value;
      render();
    }),
    segment("View", [
      ["table", "Table"],
      ["cards", "Cards"],
    ], filters.view, (value) => {
      filters.view = value;
      render();
    }),
    h("button", {
      class: "export-btn",
      type: "button",
      text: "Export CSV",
      onclick: () => exportFootballCsv(footballVisibleSchools(), meta.season),
    }),
  ]);
}

function footballCardsView(schools) {
  const grouped = groupSchoolsByConference(sortBoardSchools(schools, "rank", "asc"));
  const blocks = [];
  let lastTier = null;
  grouped.forEach((section) => {
    if (section.tier !== lastTier) {
      lastTier = section.tier;
      const title = section.tier === "Power 4" ? "Power 4" : "Group of 5 and other FBS";
      const note = section.tier === "Power 4"
        ? "SEC, Big Ten, Big 12, and ACC."
        : "Every other FBS conference, including independents when the feed lists them.";
      blocks.push(h("div", { class: "tier-block" }, [
        h("h2", { text: title }),
        h("p", { class: "tier-note", text: note }),
      ]));
    }
    blocks.push(h("section", { class: "conference" }, [
      h("h3", {}, [
        document.createTextNode(section.conference),
        h("span", { text: `${section.schools.length} schools` }),
      ]),
      h("div", { class: "grid" }, section.schools.map(schoolCard)),
    ]));
  });
  return h("div", {}, blocks);
}

function footballTableView(schools) {
  const rows = sortBoardSchools(schools, filters.boardSort, filters.boardDir);
  if (filters.grouping === "conference") {
    const grouped = groupSchoolsByConference(rows);
    return h("div", { class: "leaderboard" }, [
      leaderboardTable(grouped.flatMap((section, index) => {
        const ranked = sortBoardSchools(section.schools, filters.boardSort, filters.boardDir);
        return [
          { group: section.conference, count: ranked.length, key: `g-${index}` },
          ...ranked.map((school, rank) => ({ school, rank: rank + 1 })),
        ];
      }), { football: true, grouped: true }),
    ]);
  }
  return h("div", { class: "leaderboard" }, [
    leaderboardTable(rows.map((school, index) => ({ school, rank: index + 1 })), { football: true, grouped: false }),
  ]);
}

function leaderboardTable(entries, options) {
  const football = options.football;
  const columns = football
    ? [
        ["rank", "Rk"],
        ["team", "Team"],
        ["conf", "Conf"],
        ["record", "Record"],
        ["venue", "Venue"],
        ["crowd", "Avg Crowd"],
        ["fill", "% Full"],
        ["last", "Last Home"],
      ]
    : [
        ["rank", "Rk"],
        ["team", "Team"],
        ["conf", "Conf"],
        ["record", "Record"],
        ["venue", "Venue"],
        ["crowd", "Avg Crowd"],
        ["fill", "% Full"],
        ["last", "Last Home"],
      ];
  return h("table", {}, [
    h("thead", {}, [h("tr", {}, columns.map(([key, label]) => h("th", {
      class: `${numericBoardCol(key) ? "num" : ""}${boardSortKey() === key ? " sorted" : ""}`.trim(),
      text: `${label}${boardSortKey() === key ? (boardSortDir() === "asc" ? " ↑" : " ↓") : ""}`,
      onclick: key === "rank" ? null : () => toggleBoardSort(key, football),
    })))]),
    h("tbody", {}, entries.map((entry) => {
      if (entry.group) {
        return h("tr", { class: "group-row" }, [
          h("td", { colspan: "8", text: `${entry.group} · ${entry.count} team${entry.count === 1 ? "" : "s"}` }),
        ]);
      }
      return football ? footballBoardRow(entry.school, entry.rank) : basketballBoardRow(entry.school, entry.rank);
    })),
  ]);
}

function footballBoardRow(school, rank) {
  const href = `#/schools/${encodeURIComponent(school.slug)}`;
  return h("tr", {}, [
    h("td", { class: boardSortKey() === "rank" ? "num sorted" : "num", text: String(rank) }),
    h("td", { class: boardSortKey() === "team" ? "sorted" : "" }, [teamCell(school, href, publicRankLabel(school))]),
    h("td", { class: boardSortKey() === "conf" ? "sorted" : "", text: school.conference || "—" }),
    h("td", { class: boardSortKey() === "record" ? "sorted" : "", text: school.record || "—" }),
    h("td", { class: boardSortKey() === "venue" ? "sorted" : "" }, [
      h("div", { text: school.stadium || "—" }),
      h("div", { class: "muted", text: school.capacity == null ? "Capacity —" : `Max ${formatInt(school.capacity)}` }),
    ]),
    h("td", { class: `num${boardSortKey() === "crowd" ? " sorted" : ""}`, text: seasonAvgValue(school) }),
    h("td", { class: `num${boardSortKey() === "fill" ? " sorted" : ""}` }, [fillHeatCell(school.avg_capacity_pct)]),
    h("td", { class: boardSortKey() === "last" ? "sorted" : "" }, [
      h("div", { text: lastHomeValue(school) }),
      h("div", { class: "muted", text: lastHomeMeta(school) }),
    ]),
  ]);
}

function basketballBoardRow(school, rank) {
  const seasonYear = school._season;
  const href = `#/basketball/schools/${encodeURIComponent(school.slug)}/${seasonYear}`;
  return h("tr", {}, [
    h("td", { class: "num", text: String(rank) }),
    h("td", {}, [teamCell(school, href, null)]),
    h("td", { text: school.conference || "—" }),
    h("td", { text: school.record || "—" }),
    h("td", {}, [
      h("div", { text: school.arena || "—" }),
      h("div", { class: "muted", text: school.capacity == null ? "Capacity —" : `Max ${formatInt(school.capacity)}` }),
    ]),
    h("td", { class: "num", text: basketballAvgValue(school) }),
    h("td", { class: "num" }, [fillHeatCell(school.avg_capacity_pct)]),
    h("td", {}, [
      h("div", { text: basketballLastValue(school) }),
      h("div", { class: "muted", text: basketballLastMeta(school) }),
    ]),
  ]);
}

function teamCell(school, href, rankLabel) {
  return h("a", { class: "team-link", href, style: `--rail:${school.color || "#0f172a"}` }, [
    h("span", { class: "team-pip", "aria-hidden": "true" }),
    mark(school, 28),
    h("span", { class: "team-name", text: school.school }),
    rankLabel ? h("span", { class: "rank-badge", text: rankLabel }) : null,
    school.pro_shared_stadium ? h("span", { class: "pill pro", text: "NFL" }) : null,
  ]);
}

function schoolCard(school) {
  const rank = rankPill(school);
  const missing = school.missing_attendance_games
    ? h("span", { class: "pill warn", text: `${school.missing_attendance_games} attendance missing` })
    : null;
  const heat = fillHeatStyle(school.avg_capacity_pct);
  return h("a", {
    class: "card",
    href: `#/schools/${encodeURIComponent(school.slug)}`,
    style: `--rail:${school.color}; --meter:${heat.bg}`,
  }, [
    h("div", { class: "card-head" }, [
      mark(school, 48),
      h("div", {}, [
        h("h3", { text: school.school }),
        h("p", { class: "mascot", text: [school.mascot, school.conference].filter(Boolean).join(" · ") }),
      ]),
    ]),
    h("div", { class: "pills" }, [
      h("span", { class: "pill", text: school.record || "Record unavailable" }),
      rank,
      school.avg_capacity_pct == null ? null : fillHeatBadge(school.avg_capacity_pct),
      school.pro_shared_stadium ? h("span", { class: "pill pro", text: "NFL stadium" }) : null,
      missing,
    ]),
    h("p", { class: "capacity", text: capacityLine(school) }),
    fillMeter(school.avg_capacity_pct),
    attendancePins(school),
  ]);
}

function attendancePins(school, scope) {
  const id = `${scope || (payload && payload.meta ? payload.meta.season : "season")}:${school.slug || school.school}`;
  const avgText = seasonAvgValue(school);
  const meta = seasonAvgMeta(school);
  const avgCount = avgText === "—" || school.avg_home_attendance == null
    ? null
    : { key: `${id}:avg`, value: Number(school.avg_home_attendance), kind: "int" };
  const fillCount = school.avg_capacity_pct == null || !String(meta).endsWith("% full")
    ? null
    : { key: `${id}:fill`, value: Number(school.avg_capacity_pct), kind: "pct-full" };
  const lastText = lastHomeValue(school);
  const lastCount = lastText === "—" || school.last_home_attendance == null
    ? null
    : { key: `${id}:last`, value: Number(school.last_home_attendance), kind: "int" };
  return h("div", { class: "pins" }, [
    pin("Season avg", avgText, meta, { value: avgCount, meta: fillCount }),
    pin("Last home", lastText, lastHomeMeta(school), { value: lastCount }),
  ]);
}

function pin(label, value, meta, counts) {
  const strong = { text: value };
  const metaProps = { class: "pin-m", text: meta };
  if (counts) {
    applyCount(strong, counts.value);
    applyCount(metaProps, counts.meta);
  }
  return h("div", { class: "pin" }, [
    h("span", { class: "pin-k", text: label }),
    h("strong", strong),
    h("span", metaProps),
  ]);
}

function seasonAvgValue(school) {
  if (isCovidOmitted(school)) return "—";
  if (school.avg_home_attendance == null) return "—";
  return formatInt(Math.round(school.avg_home_attendance));
}

function seasonAvgMeta(school) {
  if (isCovidOmitted(school)) return "Omitted · COVID";
  if (!school.reported_home_games) {
    if (school.last_home_attendance_status === "not_reported" || school.missing_attendance_games) {
      return "Not reported";
    }
    return "Awaiting attendance";
  }
  if (school.avg_capacity_pct == null) return `${school.reported_home_games} reported`;
  return `${formatPct(school.avg_capacity_pct)} full`;
}

function lastHomeValue(school) {
  if (school.last_home_attendance_status !== "reported" || school.last_home_attendance == null) return "—";
  return formatInt(school.last_home_attendance);
}

function lastHomeMeta(school) {
  const status = school.last_home_attendance_status;
  const opponent = school.last_home_opponent ? `vs ${school.last_home_opponent}` : "";
  const when = formatDate(school.last_home_date);
  if (status === "reported") return [opponent, when].filter(Boolean).join(" · ") || "Reported";
  if (status === "not_reported") return ["Not reported", opponent].filter(Boolean).join(" · ");
  return "Awaiting attendance";
}

function renderSchool(slug, pageView) {
  const school = schoolsBySlug[slug];
  if (!school) {
    fill(view,
      h("a", { class: "back", href: "#/", text: "Leaderboard" }),
      h("div", { class: "error" }, [
        h("h2", { text: "School not in this cache" }),
        h("p", { text: "That program is not in the loaded season." }),
      ])
    );
    return;
  }
  const showRevenue = revenuePageRequested(slug, pageView);
  if (showRevenue) {
    renderRevenue(school, slug);
    return;
  }
  const token = ++historyToken;
  const endYear = Number(payload.meta.season);
  const nodes = [
    h("a", { class: "back", href: "#/", text: "Leaderboard" }),
    schoolIdentity(school),
    footballPercentilePanel(school),
    schoolViewToggle(slug, "attendance"),
    h("div", { class: "range-bar" }, [
      segment("Attendance range", RANGE_OPTIONS, filters.span, (value) => {
        filters.span = value === RANGE_LAST ? RANGE_LAST : Number(value);
        render();
      }),
      h("p", { class: "muted range-hint", text: rangeHint(endYear, filters.span) }),
    ]),
    h("div", { id: "school-body", "aria-live": "polite" }),
    businessNewsSection(slug),
  ];
  fill(view, ...nodes);
  if (!revenueBySlug.has(slug)) ensureRevenue(slug);
  if (filters.span === 1) {
    fillSeasonBody(school, endYear);
    return;
  }
  if (filters.span === RANGE_LAST) {
    const year = previousSeasonYear(endYear);
    const body = document.getElementById("school-body");
    body.replaceChildren(h("p", { class: "loading", text: `Loading ${year} home attendance…` }));
    loadPriorSeason(school, year, token);
    return;
  }
  const bounds = historyBounds(filters.span, endYear);
  const body = document.getElementById("school-body");
  body.replaceChildren(h("p", { class: "loading", text: `Loading ${bounds.start}–${bounds.end} home attendance…` }));
  loadHistory(slug, school, bounds, token);
}

function schoolIdentity(school) {
  return h("div", { class: "school-head", style: `--rail:${school.color}` }, [
      mark(school, 84),
      h("div", {}, [
        h("p", { class: "school-conf", text: `${school.conference} · ${school.tier}` }),
        h("h2", { text: school.school }),
        h("div", { class: "pills" }, [
          h("span", { class: "pill", text: school.record || "Record unavailable" }),
          school.pro_shared_stadium ? h("span", { class: "pill pro", text: "NFL stadium" }) : null,
          filters.span === RANGE_LAST
            ? h("span", { id: "public-rank-pill", class: "pill quiet", text: "Rank" })
            : rankPill(school, true),
          school.recent_record
            ? h("span", { class: "pill quiet", text: `Last ${school.recent_form.games}: ${school.recent_record}` })
            : null,
        ]),
        h("p", { id: "public-rank-note", class: "muted", text: filters.span === RANGE_LAST ? "" : (payload.meta.rank_note || "") }),
        h("p", { class: "capacity", text: stadiumLine(school) }),
        school.pro_shared_stadium
          ? h("p", { class: "pro-note", text: school.pro_stadium_note || "NFL stadium. Official capacity fill is not compared with on-campus stadiums." })
          : null,
        h("div", { id: "season-pins" }, [
          filters.span === RANGE_LAST ? null : attendancePins(school),
        ]),
      ]),
    ]);
}

function footballPercentilePanel(school) {
  if (!payload || !payload.schools) return null;
  return percentilePanel(school, payload.schools);
}

function revenuePageRequested(slug, pageView) {
  if (pageView !== "revenue") return false;
  if (revenueBySlug.has(slug) && !revenueBySlug.get(slug)) {
    const next = `#/schools/${encodeURIComponent(slug)}`;
    if (location.hash !== next) history.replaceState(null, "", next);
    return false;
  }
  return true;
}

function renderRevenue(school, slug) {
  const data = revenueBySlug.get(slug);
  const nodes = [
    h("a", { class: "back", href: "#/", text: "Leaderboard" }),
    schoolIdentity(school),
    footballPercentilePanel(school),
    schoolViewToggle(slug, "revenue"),
  ];
  if (!data) {
    nodes.push(h("p", { class: "loading", text: "Loading football revenue…" }));
    fill(view, ...nodes);
    ensureRevenue(slug);
    return;
  }
  nodes.push(
    h("section", { class: "panel", id: "football-revenue" }, [
      h("h3", { text: "Football revenue" }),
      h("p", { class: "muted", text: "Reported football revenue by fiscal year. A blank year was not in the filing and is not estimated. The 2020 bar is the COVID season: its change is omitted, and 2021 is compared with 2019." }),
      revenueStats(data),
      h("div", { class: "chart-wrap" }, [h("canvas", { id: "revenue-chart" })]),
      revenueFootnotes(data),
    ]),
    h("section", { class: "panel" }, [
      h("h3", { text: "Year by year" }),
      h("div", { class: "table-wrap" }, [revenueTable(data.years || [])]),
    ])
  );
  fill(view, ...nodes);
  drawRevenueChart(school, data);
}

function schoolViewOptions(slug) {
  const options = [["attendance", "Home Attendance"]];
  if (revenueBySlug.get(slug)) options.push(["revenue", "Revenue"]);
  return options;
}

function schoolViewToggle(slug, pageView) {
  const current = pageView === "revenue" ? pageView : "attendance";
  return h("div", { class: "view-toggle", id: "school-view-toggle" }, [
    segment("School view", schoolViewOptions(slug), current, (value) => {
      const base = `#/schools/${encodeURIComponent(slug)}`;
      if (value === "revenue") location.hash = `${base}/revenue`;
      else location.hash = base;
    }),
  ]);
}

function ensureRevenue(slug) {
  if (revenueBySlug.has(slug) || revenueInflight.has(slug)) return;
  revenueInflight.add(slug);
  loadSchoolRevenue(slug);
}

async function loadSchoolRevenue(slug) {
  let data = null;
  try {
    const response = await fetch(`/api/revenue/${encodeURIComponent(slug)}`);
    const body = await response.json();
    if (response.ok && body && !body.error && Array.isArray(body.years)) data = body;
  } catch (_error) {
    data = null;
  }
  revenueInflight.delete(slug);
  revenueBySlug.set(slug, data);
  const route = currentRoute();
  if (route.name !== "school" || route.slug !== slug) return;
  if (route.view !== "revenue") {
    if (data) mountSchoolViewToggle(slug, "attendance");
    return;
  }
  render();
}

function mountSchoolViewToggle(slug, pageView) {
  const existing = document.getElementById("school-view-toggle");
  const next = schoolViewToggle(slug, pageView);
  if (existing) {
    existing.replaceWith(next);
    return;
  }
  const head = view.querySelector(".school-head");
  if (!head) return;
  head.insertAdjacentElement("afterend", next);
}

function revenueStats(data) {
  const latest = data.latest || {};
  const nodes = [
    stat(formatDollars(latest.revenue_usd), `FY${latest.year} football revenue`),
  ];
  if (latest.yoy_usd != null) {
    const versus = latest.yoy_base_year && latest.yoy_base_year !== latest.year - 1
      ? `vs ${latest.yoy_base_year}`
      : `vs FY${latest.yoy_base_year}`;
    nodes.push(revenueMoveStat(latest.yoy_usd, latest.yoy_pct, versus));
  } else if (latest.year === 2020) {
    nodes.push(stat("—", "Change omitted · COVID"));
  }
  if (data.growth_10y) nodes.push(revenueGrowthStat(data.growth_10y));
  return h("div", { class: "stats rev-stats" }, nodes);
}

function revenueMoveStat(usd, pct, label) {
  const tone = usd > 0 ? "rev-up" : usd < 0 ? "rev-down" : "";
  return h("div", { class: "stat" }, [
    h("b", { class: tone }, [
      usd === 0 ? null : arrowSvg(usd > 0),
      document.createTextNode(`${formatSignedDollars(usd)} · ${formatSignedPercentPoints(pct)}`),
    ]),
    h("span", { text: label }),
  ]);
}

function revenueGrowthStat(growth) {
  return revenueMoveStat(
    growth.delta_usd,
    growth.pct,
    `10-year growth, ${growth.from_year} → ${growth.to_year}`
  );
}

function revenueFootnotes(data) {
  const seen = new Set();
  const notes = [];
  (data.years || []).forEach((row) => {
    if (!row.footnote || seen.has(row.footnote)) return;
    seen.add(row.footnote);
    notes.push(row.footnote);
  });
  return h("div", { class: "rev-footnotes" }, [
    h("p", { class: "muted", text: data.display_footnote || "" }),
    ...notes.map((text) => h("p", { class: "muted", text: `* ${text}` })),
  ]);
}

function revenueTable(rows) {
  return h("table", { class: "rev-table" }, [
    h("thead", {}, [h("tr", {}, [
      h("th", { text: "Year" }),
      h("th", { class: "num", text: "Revenue" }),
      h("th", { class: "num", text: "YoY $" }),
      h("th", { class: "num", text: "YoY %" }),
    ])]),
    h("tbody", {}, rows.map((row) => h("tr", { class: row.covid ? "rev-covid-row" : "" }, [
      h("td", {}, [
        document.createTextNode(String(row.year)),
        row.covid ? h("span", { class: "pill quiet rev-covid", text: "COVID" }) : null,
      ]),
      h("td", { class: "num", text: revenueAmount(row) }),
      yoyDollarCell(row),
      yoyPercentCell(row),
    ]))),
  ]);
}

function revenueAmount(row) {
  if (row.revenue_usd == null) return "—";
  return `${formatDollars(row.revenue_usd)}${row.footnote ? "*" : ""}`;
}

function yoyDollarCell(row) {
  if (row.covid) {
    return h("td", { class: "num" }, [
      document.createTextNode("—"),
      h("span", { class: "rev-note", text: "Omitted · COVID" }),
    ]);
  }
  if (row.yoy_usd == null) return h("td", { class: "num", text: "—" });
  return h("td", { class: `num ${yoyTone(row.yoy_usd)}` }, [
    document.createTextNode(formatSignedDollars(row.yoy_usd)),
    yoyCompareNote(row),
  ]);
}

function yoyPercentCell(row) {
  if (row.covid || row.yoy_pct == null) return h("td", { class: "num", text: "—" });
  return h("td", { class: `num ${yoyTone(row.yoy_pct)}` }, [
    document.createTextNode(formatSignedPercentPoints(row.yoy_pct)),
    yoyCompareNote(row),
  ]);
}

function yoyCompareNote(row) {
  if (row.yoy_base_year == null || row.yoy_base_year === row.year - 1) return null;
  return h("span", { class: "rev-note", text: `vs ${row.yoy_base_year}` });
}

function yoyTone(value) {
  if (value > 0) return "rev-up";
  if (value < 0) return "rev-down";
  return "";
}

function drawRevenueChart(school, data) {
  const canvas = document.getElementById("revenue-chart");
  const rows = data.years || [];
  if (!canvas || typeof Chart === "undefined") {
    canvas?.replaceWith(h("p", { text: "The chart library did not load. The table below still lists every fiscal year." }));
    return;
  }
  if (!rows.some((row) => row.revenue_usd != null)) {
    canvas.replaceWith(h("p", { text: "No reported football revenue to plot." }));
    return;
  }
  const color = school.color || "#111418";
  const chart = new Chart(canvas, {
    type: "bar",
    data: {
      labels: rows.map((row) => (row.covid ? [String(row.year), "COVID"] : String(row.year))),
      datasets: [{
        label: "Football revenue",
        data: rows.map((row) => (row.revenue_usd == null ? null : row.revenue_usd)),
        // The COVID year is drawn in neutral gray: shown, but set apart from the comparable years.
        backgroundColor: rows.map((row) => (row.covid ? "#b9bbb5" : color)),
        borderRadius: 4,
        maxBarThickness: 28,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: chartAnimation(),
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title(items) {
              const row = rows[items[0].dataIndex];
              return row.covid ? `${row.year} · COVID` : String(row.year);
            },
            label(context) {
              const row = rows[context.dataIndex];
              if (row.revenue_usd == null) return "Not reported";
              const star = row.footnote ? "*" : "";
              return `${formatDollars(row.revenue_usd)}${star}`;
            },
            afterLabel(context) {
              const row = rows[context.dataIndex];
              if (row.covid) return "YoY omitted · COVID";
              if (row.yoy_usd == null) return row.revenue_usd == null ? "" : "No prior year to compare";
              const versus = row.yoy_base_year && row.yoy_base_year !== row.year - 1
                ? ` vs ${row.yoy_base_year}`
                : "";
              return `${formatSignedDollars(row.yoy_usd)} (${formatSignedPercentPoints(row.yoy_pct)})${versus}`;
            },
            footer(items) {
              const row = rows[items[0].dataIndex];
              return row.footnote ? `* ${row.footnote}` : "";
            },
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          border: { display: false },
          ticks: { callback: (value) => formatRevenueAxis(value) },
        },
        x: {
          grid: { display: false },
          ticks: { autoSkip: false, maxRotation: 0 },
        },
      },
    },
  });
  charts.push(chart);
}

function formatDollars(value) {
  if (value == null || Number.isNaN(Number(value))) return "Unknown";
  const number = Number(value);
  if (Math.abs(number) >= 1000000) {
    const millions = number / 1000000;
    const text = Number.isInteger(millions) ? String(millions) : String(Math.round(millions * 100) / 100);
    return `$${text} million`;
  }
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(number);
}

function formatSignedDollars(value) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  const number = Number(value);
  const text = formatDollars(Math.abs(number));
  if (number > 0) return `+${text}`;
  if (number < 0) return `−${text}`;
  return text;
}

function formatSignedPercentPoints(value) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  const number = Number(value);
  const text = `${Math.abs(number).toFixed(2)}%`;
  if (number > 0) return `+${text}`;
  if (number < 0) return `−${text}`;
  return text;
}

function formatRevenueAxis(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  const abs = Math.abs(number);
  if (abs >= 1000000) {
    const millions = number / 1000000;
    const digits = abs >= 100000000 || Number.isInteger(millions) ? 0 : 1;
    return `$${millions.toFixed(digits)}M`;
  }
  return formatDollars(number);
}

function previousSeasonYear(endYear) {
  return Number(endYear) - 1;
}

function rangeHint(endYear, span) {
  if (span === RANGE_LAST) {
    return singleSeasonHint(previousSeasonYear(endYear));
  }
  if (span === 1) {
    return singleSeasonHint(endYear);
  }
  const start = endYear - span + 1;
  const base = `${start}–${endYear}: average reported home attendance by season. Missing years stay blank.`;
  if (windowIncludesCovid(start, endYear)) {
    return `${base} 2020 is omitted as the COVID season, so this window uses the other seasons only.`;
  }
  return base;
}

function singleSeasonHint(year) {
  if (Number(year) === 2020) {
    return "2020 is omitted as the COVID season. The season average is not shown. Individual games stay in the cache and are not averaged.";
  }
  return `${year} home games, one bar or point per opponent. Gaps are unreported or not yet played.`;
}

function windowIncludesCovid(start, end) {
  return Number(start) <= 2020 && Number(end) >= 2020;
}

function isCovidOmitted(row) {
  if (!row) return false;
  if (row.attendance_omitted === "covid") return true;
  const year = row.year != null ? row.year : row.season;
  return Number(year) === 2020;
}

function historyBounds(span, endYear) {
  return { start: endYear - span + 1, end: endYear };
}

function businessNewsSection(slug) {
  const token = ++newsToken;
  const section = h("section", { class: "panel", id: "business-news" }, [
    h("h3", { text: "Business & athletics news" }),
    h("p", { class: "muted", text: "NIL, media rights, sponsorships, stadium work, and department money for this program. Headline and link only." }),
    h("div", { id: "business-news-body", "aria-live": "polite" }),
  ]);
  queueMicrotask(() => loadBusinessNews(slug, token));
  return section;
}

async function loadBusinessNews(slug, token) {
  const node = document.getElementById("business-news-body");
  if (!node) return;
  const remembered = businessNewsBySlug.get(slug);
  if (remembered) {
    renderBusinessNews(node, remembered);
    return;
  }
  node.replaceChildren(h("p", { class: "loading", text: "Loading athletics business headlines…" }));
  let body;
  try {
    const response = await fetch(`/api/school/${encodeURIComponent(slug)}/business-news`);
    body = await response.json();
    if (token !== newsToken) return;
    if (!response.ok || body.error) {
      renderBusinessNews(node, {
        items: [],
        note: body.message || "Business headlines could not be loaded.",
        attribution: body.attribution,
      });
      return;
    }
  } catch (_error) {
    if (token !== newsToken) return;
    renderBusinessNews(node, { items: [], note: "Business headlines could not be loaded." });
    return;
  }
  if (token !== newsToken) return;
  businessNewsBySlug.set(slug, body);
  const current = document.getElementById("business-news-body");
  if (current) renderBusinessNews(current, body);
}

function renderBusinessNews(node, body) {
  const items = body.items || [];
  const list = items.length
    ? h("ul", { class: "news-list" }, items.map(newsRow))
    : h("p", { text: body.note || "No recent athletics-business headlines turned up for this program." });
  // The API's full attribution (licensing fine print) stays in body.attribution; visitors get the short credit.
  fill(node,
    list,
    h("p", { class: "muted news-attr", text: "Headlines via Google News. Each one links to the original story." })
  );
}

function newsRow(item) {
  const meta = [item.source, formatNewsDate(item.published_at)].filter(Boolean).join(" · ");
  return h("li", {}, [
    h("a", { href: item.url, target: "_blank", rel: "noopener noreferrer" }, [
      h("strong", { text: item.title }),
      meta ? h("span", { text: meta }) : null,
    ]),
  ]);
}

function formatNewsDate(value) {
  if (!value) return "";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return formatDate(value);
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(date);
}

async function loadPriorSeason(school, year, token) {
  let seasonBody;
  try {
    seasonBody = await loadSeasonPayload(year);
  } catch (error) {
    if (token !== historyToken) return;
    renderHistoryError(error.message || `${year} could not be loaded.`);
    return;
  }
  if (token !== historyToken) return;
  const prior = findPriorSchool(seasonBody, school);
  if (!prior) {
    renderHistoryError(`${school.school} is not in the ${year} cache. Attendance was not fabricated.`);
    return;
  }
  const rankNode = document.getElementById("public-rank-pill");
  if (rankNode) {
    const label = publicRankLabel(prior);
    rankNode.className = label ? "pill rank" : "pill unranked";
    rankNode.textContent = label || "Unranked";
  }
  const rankNote = document.getElementById("public-rank-note");
  if (rankNote) rankNote.textContent = (seasonBody.meta && seasonBody.meta.rank_note) || "";
  const pins = document.getElementById("season-pins");
  if (pins) {
    pins.replaceChildren(attendancePins(prior, year));
    if (!motionFromRender) {
      motionSwap(pins);
      motionCounts(pins);
    }
  }
  fillSeasonBody(prior, year);
}

async function loadSeasonPayload(year) {
  if (seasonPayloads.has(year)) return seasonPayloads.get(year);
  const response = await fetch(`/api/season?year=${encodeURIComponent(year)}`);
  const body = await response.json();
  if (!response.ok || body.error) {
    throw new Error(body.message || "That season could not be loaded.");
  }
  seasonPayloads.set(year, body);
  return body;
}

function findPriorSchool(seasonBody, school) {
  const schools = seasonBody.schools || [];
  return schools.find((row) => row.id != null && row.id === school.id)
    || schools.find((row) => row.slug === school.slug)
    || null;
}

function fillSeasonBody(school, seasonYear) {
  const year = seasonYear == null ? Number(payload.meta.season) : Number(seasonYear);
  const games = school.home_games || [];
  const gaps = games.filter((game) => game.attendance_status !== "reported");
  const body = document.getElementById("school-body");
  if (!body) return;
  const covid = isCovidOmitted(school) || year === 2020;
  fill(body,
    h("section", { class: "panel" }, [
      h("h3", { text: "Home attendance by opponent" }),
      covid
        ? h("p", { class: "muted", text: "2020 is omitted as the COVID season. The season average is not shown. Game rows stay in the cache and are not averaged. Missing values are not drawn as zero." })
        : null,
      h("div", { class: "chart-wrap" }, [h("canvas", { id: "attendance-chart" })]),
      gaps.length
        ? h("ul", { class: "badge-list" }, gaps.map((game) => h("li", {}, [
            h("span", {
              class: game.attendance_status === "not_reported" ? "pill warn" : "pill quiet",
              text: `${game.label} · ${statusLabel(game.attendance_status)}`,
            }),
          ])))
        : h("p", { class: "muted", text: "Every home game in this cache has a reported attendance." }),
    ]),
    h("section", { class: "panel" }, [
      h("h3", { text: "Home games" }),
      games.length
        ? h("div", { class: "table-wrap" }, [gameTable(games)])
        : h("p", { text: "No on-campus home games are in this cache." }),
    ])
  );
  drawAttendanceChart(school, games);
  afterPartial(body);
}

async function loadHistory(slug, school, bounds, token) {
  let body;
  try {
    const response = await fetch(
      `/api/school/${encodeURIComponent(slug)}?from=${bounds.start}&to=${bounds.end}`
    );
    body = await response.json();
    if (token !== historyToken) return;
    if (!response.ok || body.error) {
      renderHistoryError(body.message || "The history could not be loaded.");
      return;
    }
  } catch (_error) {
    if (token !== historyToken) return;
    renderHistoryError("The history could not be loaded. If you are serving the site, check that it is still running.");
    return;
  }
  if (token !== historyToken) return;
  renderHistory(school, body);
}

function renderHistoryError(message) {
  const node = document.getElementById("school-body");
  if (!node) return;
  node.replaceChildren(h("div", { class: "error" }, [
    h("h2", { text: "That range is not available" }),
    h("p", { text: message }),
  ]));
}

function renderHistory(school, history) {
  const node = document.getElementById("school-body");
  if (!node) return;
  const rows = windowRows(history);
  const reported = reportedSeasons(history.school.seasons);
  const delta = reported.length >= 2 ? attendanceDelta(reported) : null;
  const plottable = rows.some((row) => historyAverage(row) != null);
  fill(node,
    h("section", { class: "panel" }, [
      h("h3", { text: "Average home attendance by season" }),
      h("p", { class: "muted", text: historyChartIntro(history) }),
      delta ? h("div", { class: "stats" }, [
        stat(signedCrowd(delta.delta), `Change, ${delta.from} to ${delta.to}`),
        stat(formatMaybeInt(delta.last), `${delta.to} average`),
        stat(String(reported.length), "Seasons with a reported average"),
      ]) : h("p", { class: "muted", text: reported.length
        ? "One season in this window has a reported average, so there is no change to compare yet."
        : "No reported home attendance in this window." }),
      plottable
        ? h("div", { class: "chart-wrap" }, [h("canvas", { id: "history-chart" })])
        : h("p", { text: "Nothing to plot yet. The table lists every year in the window." }),
      h("p", { class: "muted", text: historyNotes(history) }),
    ]),
    h("section", { class: "panel" }, [
      h("h3", { text: "Seasons in this window" }),
      h("div", { class: "table-wrap" }, [historyTable(rows)]),
    ])
  );
  if (plottable) drawHistoryChart(school, rows);
  afterPartial(node);
}

function windowRows(history) {
  const byYear = new Map((history.school.seasons || []).map((season) => [season.year, season]));
  const missing = new Set(history.missing_years || []);
  const rows = [];
  for (let year = history.from; year <= history.to; year += 1) {
    if (byYear.has(year)) rows.push({ year, season: byYear.get(year), kind: "cached" });
    else if (missing.has(year)) rows.push({ year, season: null, kind: "missing" });
    else rows.push({ year, season: null, kind: "absent" });
  }
  return rows;
}

function historyChartIntro(history) {
  const base = "Each bar is the average of reported non-neutral home games that season. A blank year was not cached, the school was not in that file, or no attendance was reported. Those years are not estimated.";
  if (history.attendance_note || windowIncludesCovid(history.from, history.to)) {
    return `${base} 2020 is omitted as the COVID season and is not included in the average or the change between seasons.`;
  }
  return base;
}

function reportedSeasons(seasons) {
  return (seasons || []).filter((season) => season && !isCovidOmitted(season) && season.avg_home_attendance != null);
}

function historyAverage(row) {
  if (!row || !row.season || isCovidOmitted(row.season) || Number(row.year) === 2020) return null;
  return row.season.avg_home_attendance != null ? row.season.avg_home_attendance : null;
}

function historyNotes(history) {
  const parts = [];
  if (history.missing_years && history.missing_years.length) {
    const years = formatYearList(history.missing_years);
    const verb = history.missing_years.length === 1 ? "is" : "are";
    parts.push(`${years} ${verb} not in the local cache, so ${history.missing_years.length === 1 ? "that year is" : "those years are"} blank.`);
  }
  if (history.sample_years && history.sample_years.length) {
    const years = formatYearList(history.sample_years);
    const verb = history.sample_years.length === 1 ? "is" : "are";
    parts.push(`${years} ${verb} the labeled sample, not a live College Football Data cache.`);
  }
  if (history.attendance_note) parts.push(history.attendance_note);
  else if (windowIncludesCovid(history.from, history.to)) {
    parts.push("2020 is omitted as the COVID season. That year is left out of averages even when the cache has a crowd. A last-10 window that includes 2020 uses the other seasons only.");
  }
  if (!parts.length) return "Every year in this window has a cache file. Averages still skip games with no reported attendance.";
  return parts.join(" ");
}

function historyTable(rows) {
  return h("table", {}, [
    h("thead", {}, [h("tr", {}, [
      h("th", { text: "Year" }),
      h("th", { text: "Conference" }),
      h("th", { class: "num", text: "Avg home" }),
      h("th", { class: "num", text: "Reported" }),
      h("th", { text: "Last home" }),
    ])]),
    h("tbody", {}, rows.map((row) => h("tr", {}, [
      h("td", { text: String(row.year) }),
      h("td", { text: row.season ? (row.season.conference || "—") : "—" }),
      h("td", { class: "num", text: historyAvgText(row) }),
      h("td", { class: "num", text: historyReportedText(row) }),
      h("td", { text: historyLastText(row) }),
    ]))),
  ]);
}

function historyAvgText(row) {
  if (row.kind === "cached" && (isCovidOmitted(row.season) || Number(row.year) === 2020)) return "Omitted · COVID";
  if (row.kind === "missing") return "Not in cache";
  if (row.kind === "absent") return "Not in that season";
  if (row.season.avg_home_attendance == null) return "—";
  return formatInt(Math.round(row.season.avg_home_attendance));
}

function historyReportedText(row) {
  if (!row.season || isCovidOmitted(row.season) || Number(row.year) === 2020) return "—";
  return String(row.season.reported_home_games || 0);
}

function historyLastText(row) {
  if (row.season && (isCovidOmitted(row.season) || Number(row.year) === 2020)) return "Omitted · COVID";
  if (!row.season) return "—";
  if (row.season.last_home_attendance_status === "reported" && row.season.last_home_attendance != null) {
    const opponent = row.season.last_home_opponent ? ` vs ${row.season.last_home_opponent}` : "";
    return `${formatInt(row.season.last_home_attendance)}${opponent}`;
  }
  if (row.season.last_home_attendance_status === "not_reported") return "Not reported";
  return "Awaiting attendance";
}

function attendanceDelta(reported) {
  const first = reported[0];
  const last = reported[reported.length - 1];
  return {
    from: first.year,
    to: last.year,
    last: last.avg_home_attendance,
    delta: last.avg_home_attendance - first.avg_home_attendance,
  };
}

function drawHistoryChart(school, rows) {
  const canvas = document.getElementById("history-chart");
  if (!canvas || typeof Chart === "undefined") {
    canvas?.replaceWith(h("p", { text: "The chart library did not load. The table below still lists every season." }));
    return;
  }
  const chart = new Chart(canvas, {
    type: "bar",
    data: {
      labels: rows.map((row) => String(row.year)),
      datasets: [{
        label: "Average home attendance",
        data: rows.map((row) => historyAverage(row)),
        backgroundColor: school.color || "#111418",
        borderRadius: 4,
        maxBarThickness: 36,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: chartAnimation(),
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label(context) {
              const row = rows[context.dataIndex];
              if (!row.season) {
                return row.kind === "missing" ? "Not in cache" : "School not in that season's cache";
              }
              if (isCovidOmitted(row.season) || Number(row.year) === 2020) {
                return "Omitted, COVID season. Not included in averages.";
              }
              if (row.season.avg_home_attendance == null) return "No reported attendance";
              const games = row.season.reported_home_games || 0;
              return `${formatInt(Math.round(row.season.avg_home_attendance))} · ${games} reported`;
            },
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          border: { display: false },
          ticks: { callback: (value) => compactNumber.format(value) },
        },
        x: { grid: { display: false } },
      },
    },
  });
  charts.push(chart);
}

function renderAnalysis() {
  const analysis = payload.analysis;
  const meta = payload.meta;
  fill(view,
    h("h1", { class: "page-title", text: "Record vs. home fill" }),
    h("div", { class: "kpi-callouts" }, [
      kpiCallout(formatStat(analysis.pearson_r), "Pearson r, win % vs capacity %"),
      kpiCallout(String(analysis.n_teams), "Teams analyzed"),
      kpiCallout(slopeCallout(analysis), "Win-% to fill-% slope"),
      kpiCallout(formatStat(analysis.recent_form_pearson_r), `Recent form r (last ${analysis.methodology.recent_form_window})`),
    ]),
    h("details", { class: "method-note" }, [
      h("summary", { text: "Methodology & Definitions" }),
      h("p", { text: analysis.relationship }),
      meta.synthetic
        ? h("p", { text: "These figures are computed from the sample fixture. They are not a finding about the 2026 season." })
        : null,
      h("p", { class: "muted", text: analysis.raw_attendance_pearson_r == null
        ? "Raw attendance correlation is not estimated."
        : `Secondary check against raw crowd size: Pearson r ${formatStat(analysis.raw_attendance_pearson_r)} across ${analysis.raw_attendance_n} teams. Stadium size dominates that number, so capacity percentage stays the primary measure.` }),
      ...analysis.methodology.paragraphs.map((paragraph) => h("p", { text: paragraph })),
      h("p", { class: "muted", text: analysis.pregame.note }),
      analysis.omitted.length
        ? h("p", { class: "muted", text: `${analysis.n_omitted} teams were left out. ${omittedSummary(analysis.omitted)}` })
        : null,
    ]),
    loyaltySection(),
    proStadiumSection(analysis),
    sportLeanSection(),
    growthSection(meta.season),
    scatterSection(),
    h("section", { class: "panel" }, [
      h("h3", { text: "Outliers" }),
      analysis.outliers.length
        ? h("div", { class: "outlier-grid" }, analysis.outliers.map(outlierCard))
        : h("p", { text: analysis.outlier_note }),
    ]),
    h("section", { class: "panel" }, [
      h("h3", { text: "Teams in the fit" }),
      analysis.points.length
        ? h("div", { class: "fit-table table-wrap" }, [fitTable(analysis.points)])
        : h("p", { text: "No teams qualified for the fit." }),
    ])
  );
  paintLoyalty();
  paintScatter();
  paintSportLean();
}

let scatterRange = "this";
let scatterToken = 0;

let leanRange = "this";
let leanToken = 0;
let leanLabel = "all";
let leanConference = "all";
let leanSort = { key: "gap", dir: "desc" };
const leanPayloads = new Map();
const LEAN_FOOTBALL = "Football School";
const LEAN_BASKETBALL = "Basketball School";
const LEAN_BOTH = "Football & Basketball School";
const LEAN_NEUTRAL = "No clear lean";
const LEAN_ORDER = [LEAN_FOOTBALL, LEAN_BASKETBALL, LEAN_BOTH, LEAN_NEUTRAL];
const LEAN_STYLE = {
  [LEAN_FOOTBALL]: { key: "football", color: "#1f5fa8", shape: "triangle" },
  [LEAN_BASKETBALL]: { key: "basketball", color: "#b3261e", shape: "rectRot" },
  [LEAN_BOTH]: { key: "both", color: "#0e7c4a", shape: "circle" },
  [LEAN_NEUTRAL]: { key: "neutral", color: "#6b7078", shape: "rect" },
};

function scatterSection() {
  const endYear = Number(payload.meta.season);
  return h("section", { class: "panel", id: "scatter-section" }, [
    h("div", { class: "range-bar" }, [
      segment("Scatter season", [
        ["this", "This season"],
        [RANGE_LAST, "Last season"],
      ], scatterRange, (value) => {
        scatterRange = value;
        document.querySelectorAll("#scatter-section .segment button").forEach((button) => {
          const selected = value === RANGE_LAST ? "Last season" : "This season";
          button.setAttribute("aria-pressed", button.textContent.trim() === selected ? "true" : "false");
        });
        paintScatter();
      }),
      h("p", { class: "muted range-hint", id: "scatter-hint", text: scatterHint(endYear, payload) }),
    ]),
    h("h3", { text: "Capacity filled vs season record" }),
    h("div", { id: "scatter-body", "aria-live": "polite" }, [
      h("div", { class: "chart-wrap" }, [h("canvas", { id: "scatter-chart" })]),
    ]),
    h("p", { class: "muted", id: "scatter-note", text: payload.analysis.outlier_note }),
  ]);
}

function paintScatter() {
  const token = ++scatterToken;
  const endYear = Number(payload.meta.season);
  if (scatterRange !== RANGE_LAST) {
    renderScatter(payload, endYear);
    return;
  }
  const year = previousSeasonYear(endYear);
  const hint = document.getElementById("scatter-hint");
  if (hint) hint.textContent = `Loading ${year}…`;
  loadSeasonPayload(year).then((seasonBody) => {
    if (token !== scatterToken) return;
    renderScatter(seasonBody, year);
  }).catch((error) => {
    if (token !== scatterToken) return;
    const hintNode = document.getElementById("scatter-hint");
    if (hintNode) hintNode.textContent = `${year} is not in the cache.`;
    destroyScatter();
    const body = document.getElementById("scatter-body");
    if (!body) return;
    body.replaceChildren(h("div", { class: "error" }, [
      h("h2", { text: "That season is not available" }),
      h("p", { text: error.message || `${year} could not be loaded.` }),
    ]));
  });
}

function renderScatter(seasonBody, year) {
  const hint = document.getElementById("scatter-hint");
  if (hint) hint.textContent = scatterHint(year, seasonBody);
  const note = document.getElementById("scatter-note");
  const analysis = (seasonBody && seasonBody.analysis) || { points: [], outlier_note: "" };
  const covid = seasonIsCovid(year, seasonBody);
  if (note) {
    note.textContent = covid
      ? "2020 is omitted as the COVID season. This chart is not drawn from that year's crowds."
      : (analysis.outlier_note || "");
  }
  destroyScatter();
  const body = document.getElementById("scatter-body");
  if (!body) return;
  if (covid) {
    body.replaceChildren(h("p", { text: "Omitted · COVID" }));
    afterPartial(body);
    return;
  }
  body.replaceChildren(h("div", { class: "chart-wrap" }, [h("canvas", { id: "scatter-chart" })]));
  drawScatter(analysis);
  afterPartial(body);
}

function scatterHint(year, seasonBody) {
  if (seasonIsCovid(year, seasonBody)) {
    return "2020 is omitted as the COVID season. This chart is not drawn from that year's crowds.";
  }
  return `${year} season. The fit uses this year only.`;
}

function destroyScatter() {
  const kept = [];
  charts.forEach((chart) => {
    if (chart.canvas && chart.canvas.id === "scatter-chart") chart.destroy();
    else kept.push(chart);
  });
  charts = kept;
}

function sportLeanSection() {
  const endYear = Number(payload.meta.season);
  const year = leanRange === RANGE_LAST ? previousSeasonYear(endYear) : endYear;
  return h("section", { class: "panel", id: "sport-lean" }, [
    h("div", { class: "range-bar" }, [
      segment("Comparison season", [
        ["this", "This season"],
        [RANGE_LAST, "Last season"],
      ], leanRange, (value) => {
        leanRange = value;
        document.querySelectorAll("#sport-lean .segment button").forEach((button) => {
          const selected = value === RANGE_LAST ? "Last season" : "This season";
          button.setAttribute("aria-pressed", button.textContent.trim() === selected ? "true" : "false");
        });
        paintSportLean();
      }),
      h("p", { class: "muted range-hint", id: "lean-hint", text: leanPayloads.has(year) ? leanHint(leanPayloads.get(year)) : "" }),
    ]),
    h("h3", { text: "Football school or basketball school?" }),
    h("p", { class: "sublede", text: "Average home capacity filled, football against the same school's men's basketball team." }),
    h("div", { id: "lean-body" }),
  ]);
}

function paintSportLean() {
  const token = ++leanToken;
  const endYear = Number(payload.meta.season);
  const year = leanRange === RANGE_LAST ? previousSeasonYear(endYear) : endYear;
  const hint = document.getElementById("lean-hint");
  const node = document.getElementById("lean-body");
  if (!node) return;
  if (!leanPayloads.has(year)) {
    if (hint) hint.textContent = `Loading ${year}…`;
    node.replaceChildren(h("p", { class: "loading", text: "Loading the football and basketball comparison…" }));
  }
  loadSportLean(year).then((body) => {
    if (token !== leanToken) return;
    renderSportLean(body, true);
  }).catch((error) => {
    if (token !== leanToken) return;
    destroyLeanChart();
    const hintNode = document.getElementById("lean-hint");
    if (hintNode) hintNode.textContent = "That comparison is not available.";
    const current = document.getElementById("lean-body");
    if (!current) return;
    current.replaceChildren(h("div", { class: "error" }, [
      h("h2", { text: "The comparison is not available" }),
      h("p", { text: error.message || "Football and basketball could not be paired." }),
    ]));
  });
}

async function loadSportLean(year) {
  if (leanPayloads.has(year)) return leanPayloads.get(year);
  const response = await fetch(`/api/analysis/sport-lean?football_year=${encodeURIComponent(year)}`);
  const body = await response.json();
  if (!response.ok || body.error) {
    throw new Error(body.message || "The comparison could not be loaded.");
  }
  leanPayloads.set(year, body);
  return body;
}

function renderSportLean(body, animate) {
  const hint = document.getElementById("lean-hint");
  if (hint) hint.textContent = leanHint(body);
  const node = document.getElementById("lean-body");
  if (!node) return;
  destroyLeanChart();
  if (body.omitted === "covid") {
    node.replaceChildren(h("p", { text: body.note || "2020 is omitted as the COVID season." }));
    return;
  }
  const schools = body.schools || [];
  const conferences = body.conferences || [];
  if (leanConference !== "all" && !conferences.some((row) => row.name === leanConference)) leanConference = "all";
  if (leanLabel !== "all" && !schools.some((row) => row.label === leanLabel)) leanLabel = "all";
  const shown = leanFiltered(schools);
  const thresholds = body.thresholds || {};
  const minGames = thresholds.min_home_games || 3;
  fill(node,
    body.note ? h("p", { class: "lean-early", text: body.note }) : null,
    h("div", { class: "lean-rules" }, (body.rules || []).map((paragraph) => h("p", { text: paragraph }))),
    h("div", { class: "stats lean-stats" }, [
      leanStat(body, "football_school", LEAN_FOOTBALL, "Football schools"),
      leanStat(body, "basketball_school", LEAN_BASKETBALL, "Basketball schools"),
      leanStat(body, "both", LEAN_BOTH, "Both sports"),
      leanStat(body, "no_clear_lean", LEAN_NEUTRAL, "No clear lean"),
    ]),
    schools.length
      ? h("div", { class: "chart-wrap lean-chart" }, [
        h("canvas", { id: "sport-lean-chart", role: "img", "aria-label": leanChartLabel(body) }),
      ])
      : h("p", { text: "No school has enough reported games in both sports to plot yet." }),
    schools.length ? h("ul", { class: "lean-key" }, LEAN_ORDER.map((label) => leanKeyItem(label))) : null,
    schools.length ? h("p", { class: "muted lean-zone-note", text: leanZoneNote(body) }) : null,
    schools.length ? leanToolbar(body, shown.length, schools.length) : null,
    h("div", { id: "lean-list" }, [leanBoard(shown)]),
    leanExclusions(body, minGames),
  );
  if (schools.length) drawSportLean(shown, schools, thresholds, animate);
  const list = document.getElementById("lean-list");
  if (list && animate) afterPartial(list);
}

function leanHint(body) {
  if (!body) return "";
  if (body.omitted === "covid") return body.note || "2020 is omitted as the COVID season.";
  return body.pairing || "";
}

function leanStat(body, countKey, label, caption) {
  const style = LEAN_STYLE[label] || LEAN_STYLE[LEAN_NEUTRAL];
  const value = (body.counts && body.counts[countKey]) || 0;
  const year = body.football_season;
  return h("div", { class: `stat lean-${style.key}` }, [
    h("b", countProps(String(value), {
      key: `lean:${year}:${countKey}`,
      value,
      kind: "int",
    })),
    h("span", { text: caption }),
  ]);
}

function leanChartLabel(body) {
  const counts = body.counts || {};
  const gap = (body.thresholds && body.thresholds.gap_points) || 15;
  return [
    "Scatter plot of football home fill against basketball home fill.",
    `${counts.football_school || 0} football schools, ${counts.basketball_school || 0} basketball schools,`,
    `${counts.both || 0} football and basketball schools, and ${counts.no_clear_lean || 0} with no clear lean.`,
    `Shaded bands use a ${gap} point gap.`,
  ].join(" ");
}

function leanZoneNote(body) {
  const gap = body.thresholds.gap_points;
  const both = Math.round(body.thresholds.both_min_fill * 100);
  const cap = Math.round(body.thresholds.fill_cap * 100);
  return `Blue is a football fill at least ${gap} points higher. Red is a basketball fill at least ${gap} points higher. Green is within ${gap} points and at least ${both}% in both. The dashed line is an equal fill. A dot can sit past ${cap}% when the reported average is over capacity. The label caps each sport at ${cap}%.`;
}

function leanKeyItem(label) {
  const style = LEAN_STYLE[label];
  return h("li", { class: `lean-${style.key}` }, [
    h("span", { class: "lean-mark", "aria-hidden": "true" }),
    h("span", { text: label }),
  ]);
}

function leanToolbar(body, shown, total) {
  const counts = body.counts || {};
  const labelOptions = [["all", `All ${counts.classified || total}`]];
  const chipCount = {
    [LEAN_FOOTBALL]: counts.football_school || 0,
    [LEAN_BASKETBALL]: counts.basketball_school || 0,
    [LEAN_BOTH]: counts.both || 0,
    [LEAN_NEUTRAL]: counts.no_clear_lean || 0,
  };
  LEAN_ORDER.forEach((label) => {
    if (chipCount[label]) labelOptions.push([label, `${leanChipLabel(label)} ${chipCount[label]}`]);
  });
  const conferenceOptions = [["all", "All conferences"]];
  (body.conferences || []).forEach((row) => {
    conferenceOptions.push([row.name, `${row.name} ${row.count}`]);
  });
  return h("div", { class: "lean-toolbar" }, [
    chips("Label", labelOptions, leanLabel, (value) => {
      leanLabel = value;
      renderSportLean(body, false);
    }),
    chips("Conference", conferenceOptions, leanConference, (value) => {
      leanConference = value;
      renderSportLean(body, false);
    }),
    h("div", { class: "lean-sort", role: "group", "aria-label": "Sort schools" }, leanSortButtons(body)),
    h("p", { class: "muted lean-count", text: shown === total ? `${total} schools` : `${shown} of ${total} schools` }),
  ]);
}

function leanChipLabel(label) {
  if (label === LEAN_FOOTBALL) return "Football";
  if (label === LEAN_BASKETBALL) return "Basketball";
  if (label === LEAN_BOTH) return "Both";
  return "No clear lean";
}

function leanSortButtons(body) {
  const options = [
    ["gap", "Gap"],
    ["football_fill", "Football"],
    ["basketball_fill", "Basketball"],
    ["school", "School"],
    ["conference", "Conference"],
    ["label", "Label"],
  ];
  return options.map(([key, text]) => {
    const active = leanSort.key === key;
    const arrow = active ? (leanSort.dir === "asc" ? " ↑" : " ↓") : "";
    return h("button", {
      type: "button",
      text: `${text}${arrow}`,
      "aria-pressed": active ? "true" : "false",
      onclick: () => {
        if (leanSort.key === key) leanSort = { key, dir: leanSort.dir === "asc" ? "desc" : "asc" };
        else leanSort = { key, dir: key === "school" || key === "conference" || key === "label" ? "asc" : "desc" };
        renderSportLean(body, false);
      },
    });
  });
}

function leanFiltered(schools) {
  return schools.filter((row) => {
    if (leanLabel !== "all" && row.label !== leanLabel) return false;
    if (leanConference !== "all" && row.conference !== leanConference) return false;
    return true;
  }).sort(leanCompare);
}

function leanCompare(a, b) {
  const sign = leanSort.dir === "asc" ? 1 : -1;
  const key = leanSort.key;
  let result = 0;
  if (key === "label") result = leanLabelRank(a.label) - leanLabelRank(b.label);
  else if (key === "school" || key === "conference") {
    const left = (a[key] || "").toLowerCase();
    const right = (b[key] || "").toLowerCase();
    result = left < right ? -1 : left > right ? 1 : 0;
  } else {
    const left = Number(a[key]);
    const right = Number(b[key]);
    result = left === right ? 0 : left < right ? -1 : 1;
  }
  if (result) return result * sign;
  return (a.school || "").localeCompare(b.school || "");
}

function leanLabelRank(label) {
  const index = LEAN_ORDER.indexOf(label);
  return index === -1 ? LEAN_ORDER.length : index;
}

function leanBoard(rows) {
  if (!rows.length) return h("p", { text: "No schools match those filters." });
  return h("div", { class: "lean-board" }, [
    h("div", { class: "lean-head", "aria-hidden": "true" }, [
      h("span", { text: "" }),
      h("span", { text: "School" }),
      h("span", { text: "Conference" }),
      h("span", { class: "num", text: "Football" }),
      h("span", { class: "num", text: "Basketball" }),
      h("span", { class: "num", text: "Gap" }),
      h("span", { text: "Label" }),
    ]),
    ...rows.map(leanRow),
  ]);
}

function leanRow(row) {
  const style = LEAN_STYLE[row.label] || LEAN_STYLE[LEAN_NEUTRAL];
  return h("a", {
    class: "lean-row",
    href: `#/schools/${encodeURIComponent(row.slug)}`,
  }, [
    mark(row, 36),
    h("span", { class: "lean-who" }, [
      h("strong", { text: row.school }),
      h("span", { class: "lean-sub", text: row.conference || "—" }),
    ]),
    h("span", { class: "lean-confcol", text: row.conference || "—" }),
    h("span", { class: "lean-metrics" }, [
      leanMetric("Football", formatPct(row.football_fill), false),
      leanMetric("Basketball", formatPct(row.basketball_fill), false),
      leanMetric("Gap", formatGap(row.gap), `lean-gap lean-${style.key}`),
    ]),
    h("span", { class: `lean-tag lean-${style.key}` }, [
      h("span", { class: "lean-mark", "aria-hidden": "true" }),
      h("span", { text: row.label }),
    ]),
  ]);
}

function leanMetric(label, value, extra) {
  return h("span", { class: extra ? `lean-metric ${extra}` : "lean-metric" }, [
    h("span", { class: "lean-k", text: label }),
    h("strong", { text: value }),
  ]);
}

function leanExclusions(body, minGames) {
  const short = body.not_enough_games || [];
  const pro = body.pro_shared_stadiums || [];
  const missing = body.missing_capacity || [];
  const unmatched = body.unmatched || [];
  const nodes = [];
  if (short.length) {
    nodes.push(h("p", { class: "muted", text: `${short.length} ${short.length === 1 ? "school is" : "schools are"} off the chart until both sports have at least ${minGames} reported home games.` }));
    nodes.push(h("details", { class: "lean-more" }, [
      h("summary", { text: `Not enough games yet (${short.length})` }),
      h("p", { text: short.map((row) => `${row.school} (football ${row.football_games}, basketball ${row.basketball_games})`).join("; ") + "." }),
    ]));
  }
  if (pro.length) {
    const names = pro.map((row) => row.school).join(", ");
    nodes.push(h("p", { class: "muted", text: `${pro.length} ${pro.length === 1 ? "school plays" : "schools play"} football in a shared NFL stadium and ${pro.length === 1 ? "is" : "are"} left out: ${names}.` }));
  }
  if (missing.length) {
    nodes.push(h("p", { class: "muted", text: missing.map(leanMissingSentence).join(" ") }));
  }
  if (unmatched.length) {
    const names = unmatched.map((row) => row.school).join(", ");
    nodes.push(h("p", { class: "muted", text: `${unmatched.length} ${unmatched.length === 1 ? "school has" : "schools have"} no verified men's basketball match and ${unmatched.length === 1 ? "is" : "are"} not classified: ${names}.` }));
  }
  return nodes.length ? h("div", { class: "lean-notes" }, nodes) : null;
}

function leanMissingSentence(row) {
  if (row.reason === "no_football_capacity") {
    return `${row.school} has no football capacity percentage, so it is not classified.`;
  }
  if (row.reason === "no_capacity") {
    return `${row.school} has no capacity for either sport, so it is not classified.`;
  }
  const arena = row.basketball_arena ? ` (${row.basketball_arena})` : "";
  return `${row.school} has no listed basketball capacity${arena}, so it is not classified.`;
}

function formatGap(value) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  const number = Number(value);
  const text = Math.abs(number).toFixed(1);
  if (number > 0) return `+${text}`;
  if (number < 0) return `−${text}`;
  return "0.0";
}

function leanRing(color) {
  const raw = (color || "").replace("#", "");
  if (raw.length < 6) return "#111418";
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  if (![r, g, b].every((channel) => Number.isFinite(channel))) return "#111418";
  const luminance = (0.299 * r) + (0.587 * g) + (0.114 * b);
  return luminance > 200 ? "#111418" : color;
}

function destroyLeanChart() {
  const kept = [];
  charts.forEach((chart) => {
    if (chart.canvas && chart.canvas.id === "sport-lean-chart") chart.destroy();
    else kept.push(chart);
  });
  charts = kept;
  const tip = document.getElementById("lean-tip");
  if (tip) tip.remove();
}

function drawSportLean(plotRows, allRows, thresholds, animate) {
  const canvas = document.getElementById("sport-lean-chart");
  if (!canvas) return;
  if (typeof Chart === "undefined") {
    canvas.replaceWith(h("p", { text: "The chart library did not load. The list below still has every school." }));
    return;
  }
  const gap = Number(thresholds.gap_points) || 15;
  const both = Math.round((Number(thresholds.both_min_fill) || 0.8) * 100);
  const axisMax = leanAxisMax(allRows);
  const datasets = LEAN_ORDER.map((label) => {
    const style = LEAN_STYLE[label];
    const points = plotRows.filter((row) => row.label === label).map(leanPoint);
    return {
      type: "scatter",
      label,
      data: points,
      backgroundColor: style.color,
      pointStyle: style.shape,
      pointRadius: 5,
      pointHoverRadius: 8,
      pointHitRadius: 8,
      pointBorderWidth: 1.5,
      pointBorderColor(ctx) {
        const raw = ctx.raw || {};
        return leanRing(raw.color);
      },
      pointHoverBorderWidth: 2,
    };
  });
  const chart = new Chart(canvas, {
    type: "scatter",
    data: { datasets },
    plugins: [sportLeanZonePlugin],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: animate ? chartAnimation() : false,
      clip: false,
      onHover(event, elements) {
        const target = event.native && event.native.target;
        if (target) target.style.cursor = elements.length ? "pointer" : "default";
      },
      onClick(_event, elements) {
        if (!elements.length) return;
        const item = chart.data.datasets[elements[0].datasetIndex].data[elements[0].index];
        if (item && item.slug) location.hash = `#/schools/${encodeURIComponent(item.slug)}`;
      },
      plugins: {
        legend: { display: false },
        tooltip: { enabled: false, external: sportLeanTooltip },
        sportLeanZones: { gap, both },
      },
      scales: {
        x: {
          min: 0,
          max: axisMax,
          title: { display: true, text: "Football fill", color: "#5b616b", font: { family: '"IBM Plex Sans", sans-serif', size: 12 } },
          ticks: { stepSize: 20, color: "#5b616b", callback: (value) => `${value}%` },
          grid: { color: "rgba(17, 20, 24, 0.06)" },
        },
        y: {
          min: 0,
          max: axisMax,
          title: { display: true, text: "Basketball fill", color: "#5b616b", font: { family: '"IBM Plex Sans", sans-serif', size: 12 } },
          ticks: { stepSize: 20, color: "#5b616b", callback: (value) => `${value}%` },
          border: { display: false },
          grid: { color: "rgba(17, 20, 24, 0.06)" },
        },
      },
    },
  });
  charts.push(chart);
}

function leanAxisMax(rows) {
  let high = 100;
  rows.forEach((row) => {
    high = Math.max(high, row.football_fill * 100, row.basketball_fill * 100);
  });
  return Math.max(110, Math.ceil((high + 4) / 10) * 10);
}

function leanPoint(row) {
  return {
    x: row.football_fill * 100,
    y: row.basketball_fill * 100,
    school: row.school,
    slug: row.slug,
    conference: row.conference,
    footballFill: row.football_fill,
    basketballFill: row.basketball_fill,
    gap: row.gap,
    label: row.label,
    stadium: row.football_stadium,
    arena: row.basketball_arena,
    logo: row.logo,
    color: row.color,
  };
}

function sportLeanTooltip(context) {
  const chart = context.chart;
  const tooltip = context.tooltip;
  const parent = chart.canvas && chart.canvas.parentNode;
  if (!parent) return;
  let tip = parent.querySelector(".lean-tip");
  if (!tip) {
    tip = h("div", { class: "lean-tip", id: "lean-tip" });
    parent.append(tip);
  }
  if (!tooltip || tooltip.opacity === 0) {
    tip.hidden = true;
    return;
  }
  const point = tooltip.dataPoints && tooltip.dataPoints[0] && tooltip.dataPoints[0].raw;
  if (!point || !point.school) {
    tip.hidden = true;
    return;
  }
  const style = LEAN_STYLE[point.label] || LEAN_STYLE[LEAN_NEUTRAL];
  const over = point.footballFill > 1 || point.basketballFill > 1;
  const logo = point.logo ? h("img", { alt: "", src: point.logo }) : null;
  if (logo) logo.addEventListener("error", () => logo.remove());
  tip.hidden = false;
  const lines = [
    h("div", { class: "lean-tip-top" }, [
      logo,
      h("div", {}, [
        h("strong", { text: point.school }),
        point.conference ? h("span", { class: "lean-tip-conf", text: point.conference }) : null,
      ]),
    ]),
    h("p", { class: `lean-tip-label lean-${style.key}`, text: point.label }),
    h("p", { text: `Football ${formatPct(point.footballFill)} · ${point.stadium || "Stadium not listed"}` }),
    h("p", { text: `Basketball ${formatPct(point.basketballFill)} · ${point.arena || "Arena not listed"}` }),
    h("p", { text: `Gap ${formatGap(point.gap)}` }),
  ];
  if (over) lines.push(h("p", { class: "lean-tip-cap", text: "The label caps each fill at 100%." }));
  tip.replaceChildren(...lines);
  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  let left = tooltip.caretX + 14;
  let top = tooltip.caretY - height / 2;
  if (left + width > parent.clientWidth - 8) left = tooltip.caretX - width - 14;
  if (left < 8) left = 8;
  if (top < 8) top = 8;
  if (top + height > parent.clientHeight - 8) top = Math.max(8, parent.clientHeight - height - 8);
  tip.style.transform = `translate(${left}px, ${top}px)`;
}

const sportLeanZonePlugin = {
  id: "sportLeanZones",
  beforeDraw(chart, _args, opts) {
    const xScale = chart.scales.x;
    const yScale = chart.scales.y;
    const area = chart.chartArea;
    if (!xScale || !yScale || !area) return;
    const gap = Number(opts && opts.gap) || 15;
    const both = Number(opts && opts.both);
    const bothMin = Number.isFinite(both) ? both : 80;
    const x0 = xScale.min;
    const x1 = xScale.max;
    const y0 = yScale.min;
    const y1 = yScale.max;
    const rect = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const band = clipHalfPlane(
      clipHalfPlane(rect, (point) => point[1] >= point[0] - gap, (a, b) => crossDiagonal(a, b, -gap)),
      (point) => point[1] <= point[0] + gap,
      (a, b) => crossDiagonal(a, b, gap),
    );
    const football = clipHalfPlane(rect, (point) => point[1] <= point[0] - gap, (a, b) => crossDiagonal(a, b, -gap));
    const basketball = clipHalfPlane(rect, (point) => point[1] >= point[0] + gap, (a, b) => crossDiagonal(a, b, gap));
    let bothZone = clipHalfPlane(rect, (point) => point[0] >= bothMin, (a, b) => crossVertical(a, b, bothMin));
    bothZone = clipHalfPlane(bothZone, (point) => point[1] >= bothMin, (a, b) => crossHorizontal(a, b, bothMin));
    bothZone = clipHalfPlane(bothZone, (point) => point[1] >= point[0] - gap, (a, b) => crossDiagonal(a, b, -gap));
    bothZone = clipHalfPlane(bothZone, (point) => point[1] <= point[0] + gap, (a, b) => crossDiagonal(a, b, gap));
    const ctx = chart.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(area.left, area.top, area.right - area.left, area.bottom - area.top);
    ctx.clip();
    fillPoly(ctx, xScale, yScale, band, "rgba(91, 97, 107, 0.07)");
    fillPoly(ctx, xScale, yScale, football, "rgba(31, 95, 168, 0.12)");
    fillPoly(ctx, xScale, yScale, basketball, "rgba(179, 38, 30, 0.12)");
    fillPoly(ctx, xScale, yScale, bothZone, "rgba(14, 124, 74, 0.22)");
    ctx.beginPath();
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(17, 20, 24, 0.45)";
    ctx.moveTo(xScale.getPixelForValue(x0), yScale.getPixelForValue(x0));
    ctx.lineTo(xScale.getPixelForValue(Math.min(x1, y1)), yScale.getPixelForValue(Math.min(x1, y1)));
    ctx.stroke();
    ctx.restore();
  },
};

function fillPoly(ctx, xScale, yScale, poly, color) {
  if (!poly || poly.length < 3) return;
  ctx.beginPath();
  poly.forEach((point, index) => {
    const x = xScale.getPixelForValue(point[0]);
    const y = yScale.getPixelForValue(point[1]);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function clipHalfPlane(poly, inside, cross) {
  if (!poly.length) return [];
  const output = [];
  let previous = poly[poly.length - 1];
  let previousInside = inside(previous);
  poly.forEach((current) => {
    const currentInside = inside(current);
    if (currentInside) {
      if (!previousInside) output.push(cross(previous, current));
      output.push(current);
    } else if (previousInside) {
      output.push(cross(previous, current));
    }
    previous = current;
    previousInside = currentInside;
  });
  return output;
}

function crossDiagonal(a, b, intercept) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const denom = dy - dx;
  if (Math.abs(denom) < 1e-8) return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const t = (a[0] + intercept - a[1]) / denom;
  return [a[0] + t * dx, a[1] + t * dy];
}

function crossVertical(a, b, x) {
  const dx = b[0] - a[0];
  if (Math.abs(dx) < 1e-8) return [x, (a[1] + b[1]) / 2];
  const t = (x - a[0]) / dx;
  return [x, a[1] + t * (b[1] - a[1])];
}

function crossHorizontal(a, b, y) {
  const dy = b[1] - a[1];
  if (Math.abs(dy) < 1e-8) return [(a[0] + b[0]) / 2, y];
  const t = (y - a[1]) / dy;
  return [a[0] + t * (b[0] - a[0]), y];
}

let loyaltyRange = "this";
let loyaltyToken = 0;

function loyaltySection() {
  const endYear = Number(payload.meta.season);
  return h("div", { id: "loyalty-section" }, [
    h("div", { class: "range-bar loyalty-range" }, [
      segment("Loyalty lists", [
        ["this", "This season"],
        [RANGE_LAST, "Last season"],
      ], loyaltyRange, (value) => {
        loyaltyRange = value;
        document.querySelectorAll("#loyalty-section .segment button").forEach((button) => {
          const selected = value === RANGE_LAST ? "Last season" : "This season";
          button.setAttribute("aria-pressed", button.textContent.trim() === selected ? "true" : "false");
        });
        paintLoyalty();
      }),
      h("p", { class: "muted range-hint", id: "loyalty-hint", text: loyaltyHint(endYear, payload) }),
    ]),
    h("div", { id: "loyalty-body", "aria-live": "polite" }),
  ]);
}

function paintLoyalty() {
  const token = ++loyaltyToken;
  const endYear = Number(payload.meta.season);
  const node = document.getElementById("loyalty-body");
  if (!node) return;
  if (loyaltyRange !== RANGE_LAST) {
    renderLoyalty(node, payload, endYear);
    return;
  }
  const year = previousSeasonYear(endYear);
  const hint = document.getElementById("loyalty-hint");
  if (hint) hint.textContent = `Loading ${year}…`;
  node.replaceChildren(h("p", { class: "loading", text: `Loading ${year} loyalty lists…` }));
  loadSeasonPayload(year).then((seasonBody) => {
    if (token !== loyaltyToken) return;
    const current = document.getElementById("loyalty-body");
    if (current) renderLoyalty(current, seasonBody, year);
  }).catch((error) => {
    if (token !== loyaltyToken) return;
    const current = document.getElementById("loyalty-body");
    if (!current) return;
    const hintNode = document.getElementById("loyalty-hint");
    if (hintNode) hintNode.textContent = `${year} is not in the cache.`;
    current.replaceChildren(h("div", { class: "error" }, [
      h("h2", { text: "That season is not available" }),
      h("p", { text: error.message || `${year} could not be loaded.` }),
    ]));
  });
}

function renderLoyalty(node, seasonBody, year) {
  const hint = document.getElementById("loyalty-hint");
  if (hint) hint.textContent = loyaltyHint(year, seasonBody);
  const covid = seasonIsCovid(year, seasonBody);
  const loyalty = seasonBody.analysis ? seasonBody.analysis.loyalty : null;
  const partial = !covid && Boolean(seasonBody.meta && seasonBody.meta.season_partial);
  fill(node,
    loyaltyIntro(loyalty, year, covid),
    h("div", { class: "loyalty-grid" }, [
      loyaltyPanel(
        "most-loyal",
        "Most loyal fans",
        "A record at or below the median, and the stadium is still full. Ordered from the highest share of seats filled.",
        covid ? null : (loyalty && loyalty.most_loyal),
        covid,
        partial
      ),
      loyaltyPanel(
        "soft-support",
        "Softest home support",
        "The same below-median records, ordered from the lowest share of seats filled. Empty here means empty relative to that stadium, not a smaller headcount.",
        covid ? null : (loyalty && loyalty.softest_support),
        covid,
        partial
      ),
    ])
  );
  afterPartial(node);
}

function seasonIsCovid(year, seasonBody) {
  if (Number(year) === 2020) return true;
  return Boolean(seasonBody && seasonBody.meta && seasonBody.meta.attendance_omitted === "covid");
}

function loyaltyHint(year, seasonBody) {
  if (seasonIsCovid(year, seasonBody)) {
    return "2020 is omitted as the COVID season. These lists are not ranked from that year's crowds.";
  }
  if (seasonBody && seasonBody.meta && seasonBody.meta.season_partial) {
    return `${year} is still in progress. The count beside each school is games played.`;
  }
  return `${year} season. Both lists use that year only.`;
}

function loyaltyIntro(loyalty, year, covid) {
  if (covid) {
    return h("p", { class: "sublede", text: "2020 is omitted as the COVID season. Crowds from that year stay in the cache and are not used in these lists." });
  }
  if (!loyalty || loyalty.win_pct_median == null) {
    return h("p", { class: "sublede", text: "Most loyal fans and softest home support need the same teams as the fit: two reported home crowds with a capacity percentage, and two decided games. None qualify in this cache." });
  }
  return h("p", { class: "sublede", text: `A bad record is a win percentage at or below ${formatPct(loyalty.win_pct_median)}, the median of the ${loyalty.n_qualifying} teams in the ${year} fit. ${loyalty.n_bad_record} teams are in that group. Both lists rank them by average home capacity filled, never by raw attendance.` });
}

function loyaltyPanel(id, title, blurb, rows, covid, partial) {
  let body;
  if (covid) body = h("p", { text: "Omitted · COVID" });
  else if (rows && rows.length) body = loyaltyTable(rows, partial);
  else body = h("p", { text: "No qualifying team has a below-median record in this cache." });
  return h("section", { class: "panel", id }, [
    h("h3", { text: title }),
      h("p", { class: "muted", text: blurb }),
    body,
  ]);
}

function loyaltyTable(rows, partial) {
  return h("div", { class: "table-wrap" }, [
    h("table", {}, [
      h("thead", {}, [h("tr", {}, [
        h("th", { class: "num", text: "Rk" }),
        h("th", { text: "Team" }),
        h("th", { text: "Record" }),
        h("th", { class: "num", text: "Avg Crowd" }),
        h("th", { class: "num", text: "% Full" }),
      ])]),
      h("tbody", {}, rows.map((row) => h("tr", {}, [
        h("td", { class: "num", text: String(row.rank) }),
        h("td", {}, [
          h("a", { class: "team-link", href: `#/schools/${encodeURIComponent(row.slug)}` }, [
            mark(row, 28),
            h("span", { class: "team-name", text: row.school }),
            partial && row.games_played != null ? h("span", { class: "loyal-played", text: `${row.games_played} played` }) : null,
          ]),
        ]),
        h("td", { text: row.record || "—" }),
        h("td", { class: "num", text: formatMaybeInt(row.avg_home_attendance) }),
        h("td", { class: "num" }, [fillHeatCell(row.avg_capacity_pct)]),
      ]))),
    ]),
  ]);
}

function growthSection(season) {
  const token = ++growthToken;
  const section = h("section", { id: "attendance-growth" }, [
    h("div", { id: "attendance-growth-body", "aria-live": "polite" }, [
      h("p", { class: "loading", text: "Loading attendance growth…" }),
    ]),
  ]);
  const endYear = Number(season);
  queueMicrotask(() => loadGrowth(endYear, token));
  return section;
}

async function loadGrowth(endYear, token) {
  const node = document.getElementById("attendance-growth-body");
  if (!node || !endYear) return;
  const start = endYear - 9;
  let body;
  try {
    const response = await fetch(`/api/history?from=${start}&to=${endYear}`);
    body = await response.json();
    if (token !== growthToken) return;
    if (!response.ok || body.error) {
      node.replaceChildren(h("section", { class: "panel" }, [
        h("h3", { text: "Attendance growth" }),
        h("p", { text: body.message || "Attendance growth could not be loaded." }),
      ]));
      return;
    }
  } catch (_error) {
    if (token !== growthToken) return;
    node.replaceChildren(h("section", { class: "panel" }, [
      h("h3", { text: "Attendance growth" }),
      h("p", { text: "Attendance growth could not be loaded." }),
    ]));
    return;
  }
  if (token !== growthToken) return;
  const current = document.getElementById("attendance-growth-body");
  if (current) renderGrowth(current, body.attendance_growth, body.from, body.to);
}

function renderGrowth(node, growth, yearFrom, yearTo) {
  const data = growth || {};
  const growing = data.fastest_growing || [];
  const falling = data.softest_growth || [];
  const windowLabel = yearFrom && yearTo ? `${yearFrom}–${yearTo}` : "the last 10 seasons";
  const fallingTitle = data.basis === "weakest_growth" ? "Weakest attendance growth" : "Fastest-falling crowds";
  const fallingBlurb = data.basis === "weakest_growth"
    ? "No qualifying school declined. These are the smallest growth rates in the window, still ordered by the rate rather than by crowd size."
    : "The steepest drops in average home attendance. A negative rate means the reported crowd got smaller. This is not the softest-fill list.";
  const empty = !growing.length && !falling.length;
  fill(node,
    empty
      ? h("section", { class: "panel" }, [
          h("h3", { text: "Attendance growth" }),
          h("p", { text: `Not enough cached seasons in ${windowLabel}. A school needs at least ${data.min_seasons || 5} seasons with a reported home average. Missing years are not filled in. 2020 is omitted as the COVID season and does not count toward that minimum.` }),
        ])
      : h("div", { class: "loyalty-grid" }, [
          growthPanel(
            "fastest-growing",
            "Fastest-growing fanbases",
            "Compound annual change in average home attendance. Ordered from the strongest rate, not from the biggest crowd.",
            growing
          ),
          growthPanel(fallingTitle.toLowerCase().replace(/\s+/g, "-"), fallingTitle, fallingBlurb, falling),
        ]),
    data.methodology ? howItWorks("How growth is calculated", [h("p", { text: data.methodology })]) : null
  );
  afterPartial(node);
}

function growthPanel(id, title, blurb, rows) {
  return h("section", { class: "panel", id }, [
    h("h3", { text: title }),
    h("p", { class: "muted", text: blurb }),
    rows && rows.length
      ? h("div", { class: "loyal-list" }, rows.map(growthRow))
      : h("p", { text: "No school qualified for this list." }),
  ]);
}

function growthRow(row) {
  const span = `${row.start_year}–${row.end_year} · ${row.seasons_with_average} seasons`;
  const crowds = `${formatMaybeInt(row.start_avg)} → ${formatMaybeInt(row.end_avg)}`;
  const total = row.pct_change == null ? "" : `${formatSignedPct(row.pct_change)} over the window`;
  return h("a", { class: "loyal-row", href: `#/schools/${encodeURIComponent(row.slug)}` }, [
    h("span", { class: "loyal-rank", text: String(row.rank) }),
    mark(row, 42),
    h("div", { class: "loyal-name" }, [
      h("strong", { text: row.school }),
      h("p", { text: [span, crowds, total].filter(Boolean).join(" · ") }),
    ]),
    h("div", { class: "loyal-fill" }, [
      h("strong", { class: row.cagr < 0 ? "growth-down" : "growth-up", text: `${formatSignedPct(row.cagr)}/yr` }),
      h("span", { text: "per year" }),
      h("span", { text: `Latest avg ${formatMaybeInt(row.end_avg)}` }),
    ]),
  ]);
}

function formatSignedPct(fraction) {
  if (fraction == null) return "—";
  const text = formatPct(Math.abs(fraction));
  if (fraction > 0) return `+${text}`;
  if (fraction < 0) return `−${text}`;
  return text;
}

function proStadiumSection(analysis) {
  const rows = analysis.pro_stadiums || [];
  return h("section", { class: "panel", id: "pro-stadiums" }, [
    h("h3", { text: "NFL home stadiums" }),
    h("p", { class: "muted", text: "These schools list an NFL stadium as home. Capacity and percent full are the official figures for that building, so they are not compared with on-campus college stadiums. They are left out of the fit and both ranked lists. This section is ordered by average reported crowd, not by how full the building looks." }),
    rows.length
      ? h("div", { class: "loyal-list" }, rows.map(proStadiumRow))
      : h("p", { text: "No team in this cache lists an NFL stadium as its home." }),
  ]);
}

function proStadiumRow(row) {
  const games = row.reported_home_games == null ? "" : `${row.reported_home_games} reported`;
  const meta = [row.record || "Record unavailable", games, row.pro_stadium_note].filter(Boolean).join(" · ");
  const capacity = row.capacity == null ? "Official capacity —" : `Official capacity ${formatInt(row.capacity)}`;
  const fill = row.avg_capacity_pct == null
    ? "Official fill —"
    : `Official fill ${formatPct(row.avg_capacity_pct)} · not comparable`;
  return h("a", { class: "loyal-row pro-row", href: `#/schools/${encodeURIComponent(row.slug)}` }, [
    mark(row, 42),
    h("div", { class: "loyal-name" }, [
      h("strong", { text: row.school }),
      h("p", { text: meta }),
    ]),
    h("div", { class: "loyal-fill" }, [
      h("strong", { text: formatMaybeInt(row.avg_home_attendance) }),
      h("span", { text: "avg crowd" }),
      h("span", { text: capacity }),
      h("span", { text: fill }),
    ]),
  ]);
}

function outlierCard(point) {
  const high = point.kind === "draws_above_record";
  const residual = point.residual == null ? "" : ` That is ${signedPoints(point.residual)} versus the fitted line.`;
  const story = high
    ? `${point.record}, averaging ${formatPct(point.avg_capacity_pct)} full.${residual}`
    : `${point.record}, averaging ${formatPct(point.avg_capacity_pct)} full.${residual}`;
  return h("a", { class: `outlier ${high ? "high" : "low"}`, href: `#/schools/${encodeURIComponent(point.slug)}` }, [
    h("div", {}, [
      h("strong", { text: point.school }),
      h("p", { class: "muted", text: high ? "Draws above the record" : "Soft crowd for the record" }),
      h("p", { text: story }),
      h("p", { class: "muted", text: `${point.conference} · recent form ${point.recent_record || "n/a"} · avg crowd ${formatMaybeInt(point.avg_home_attendance)}` }),
    ]),
  ]);
}

function gameTable(games) {
  const table = h("table", {}, [
    h("thead", {}, [h("tr", {}, [
      h("th", { text: "Week" }),
      h("th", { text: "Date" }),
      h("th", { text: "Opponent" }),
      h("th", { text: "Result" }),
      h("th", { class: "num", text: "Attendance" }),
      h("th", { class: "num", text: "% Full" }),
      h("th", { text: "Status" }),
    ])]),
    h("tbody", {}, games.map((game) => h("tr", {}, [
      h("td", { text: game.week == null ? "" : String(game.week) }),
      h("td", { text: formatDate(game.start_date) }),
      h("td", { text: game.opponent }),
      h("td", { text: resultText(game) }),
      h("td", { class: "num", text: game.attendance_status === "reported" ? formatInt(game.attendance) : "—" }),
      h("td", { class: "num" }, [fillHeatCell(game.capacity_pct)]),
      h("td", {}, [h("span", {
        class: game.attendance_status === "not_reported" ? "pill warn" : game.attendance_status === "reported" ? "pill" : "pill quiet",
        text: statusLabel(game.attendance_status),
      })]),
    ]))),
  ]);
  return table;
}

function fitTable(points) {
  return h("table", {}, [
    h("thead", {}, [h("tr", {}, [
      "School", "Conference", "Record", "Recent", "Avg crowd", "Capacity", "Vs line", "Flag",
    ].map((label, index) => h("th", { class: index >= 4 && index <= 6 ? "num" : "", text: label })))]),
    h("tbody", {}, points.map((point) => h("tr", {}, [
      h("td", {}, [h("a", { href: `#/schools/${encodeURIComponent(point.slug)}`, text: point.school })]),
      h("td", { text: point.conference }),
      h("td", { text: point.record || "—" }),
      h("td", { text: point.recent_record || "—" }),
      h("td", { class: "num", text: formatMaybeInt(point.avg_home_attendance) }),
      h("td", { class: "num" }, [fillHeatCell(point.avg_capacity_pct)]),
      h("td", { class: "num", text: point.residual == null ? "—" : signedPoints(point.residual) }),
      h("td", { text: flagLabel(point.kind), class: point.kind === "draws_above_record" ? "flag-high" : point.kind === "soft_crowd_for_record" ? "flag-low" : "" }),
    ]))),
  ]);
}

function drawAttendanceChart(school, games) {
  const canvas = document.getElementById("attendance-chart");
  if (!canvas || typeof Chart === "undefined") {
    canvas?.replaceWith(h("p", { text: "The chart library did not load. The table below still lists every home game." }));
    return;
  }
  const reported = games.some((game) => game.attendance_status === "reported");
  if (!games.length || !reported) {
    canvas.replaceWith(h("p", { text: games.length ? "No reported attendance to plot. Missing games are badged above and listed below." : "No home games to plot." }));
    return;
  }
  const chart = new Chart(canvas, {
    type: "line",
    data: {
      // "Wk 1 · Opponent" sets on two lines so the axis can stay level.
      labels: games.map((game) => String(game.label || "").split(" · ")),
      datasets: [{
        label: "Attendance",
        data: games.map((game) => (game.attendance_status === "reported" ? game.attendance : null)),
        borderColor: school.color,
        backgroundColor: school.color,
        borderWidth: 2,
        pointBackgroundColor: school.color,
        pointBorderColor: "#ffffff",
        pointBorderWidth: 2,
        pointRadius: 5,
        pointHoverRadius: 7,
        spanGaps: false,
        tension: 0,
      }, capacityDataset(school.capacity, games.length)],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: chartAnimation(),
      plugins: {
        legend: { display: Boolean(school.capacity) },
        tooltip: {
          callbacks: {
            label(context) {
              if (context.dataset.label === "Capacity") return `Capacity ${formatInt(school.capacity)}`;
              const game = games[context.dataIndex];
              if (game.attendance_status !== "reported") return statusLabel(game.attendance_status);
              const pct = game.capacity_pct == null ? "" : ` · ${formatPct(game.capacity_pct)} of capacity`;
              return `${formatInt(game.attendance)}${pct}`;
            },
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          border: { display: false },
          ticks: { callback: (value) => compactNumber.format(value) },
        },
        x: { grid: { display: false }, ticks: { maxRotation: 50, autoSkip: false } },
      },
    },
  });
  charts.push(chart);
}

function drawScatter(analysis) {
  const canvas = document.getElementById("scatter-chart");
  if (!canvas || typeof Chart === "undefined") return;
  if (!analysis.points.length) {
    canvas.replaceWith(h("p", { text: "Not enough teams to draw the fit." }));
    return;
  }
  const groups = {
    draws_above_record: [],
    soft_crowd_for_record: [],
    other: [],
  };
  analysis.points.forEach((point) => {
    const bucket = groups[point.kind] ? point.kind : "other";
    groups[bucket].push(pointToXY(point));
  });
  // Gray context, then the two flags in --above / --below (the pair passes the colorblind check on --paper).
  // The triangles point the way each flagged team sits against the line, so the flags never rely on color alone.
  const datasets = [
    scatterSet("Teams in the fit", groups.other, "#8b9097", "circle", 0, 4.5),
    scatterSet("Draws above the record", groups.draws_above_record, "#1f5fa8", "triangle", 0, 7),
    scatterSet("Soft crowd for the record", groups.soft_crowd_for_record, "#b3261e", "triangle", 180, 7),
  ];
  if (analysis.line) {
    datasets.push({
      type: "line",
      label: "Fitted line",
      data: [
        { x: analysis.line.x1 * 100, y: analysis.line.y1 * 100 },
        { x: analysis.line.x2 * 100, y: analysis.line.y2 * 100 },
      ],
      borderColor: "#111418",
      borderWidth: 1.5,
      borderDash: [6, 4],
      pointStyle: "line",
      pointRadius: 0,
      tension: 0,
    });
  }
  const yScale = scatterDomain(scatterPercents(analysis.points, "avg_capacity_pct"), 20, 110);
  const xScale = scatterDomain(scatterPercents(analysis.points, "win_pct"), 0, 100);
  const chart = new Chart(canvas, {
    type: "scatter",
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: chartAnimation(),
      onClick(_event, elements) {
        if (!elements.length) return;
        const item = chart.data.datasets[elements[0].datasetIndex].data[elements[0].index];
        if (item && item.slug) location.hash = `#/schools/${encodeURIComponent(item.slug)}`;
      },
      plugins: {
        legend: { align: "start", labels: { usePointStyle: true, boxWidth: 10, boxHeight: 10, padding: 18 } },
        tooltip: {
          callbacks: {
            label(context) {
              const raw = context.raw || {};
              if (!raw.school) return context.dataset.label;
              return `${raw.school}: ${raw.record}, ${Math.round(raw.y)}% full`;
            },
          },
        },
      },
      scales: {
        // includeBounds: false keeps the padded axis ends (e.g. -3% or 110.07%) from printing as ticks.
        x: { title: { display: true, text: "Season win percentage" }, min: xScale.min, max: xScale.max, ticks: { includeBounds: false, callback: (value) => `${value}%` } },
        y: { title: { display: true, text: "Average capacity filled" }, min: yScale.min, max: yScale.max, border: { display: false }, ticks: { includeBounds: false, callback: (value) => `${value}%` } },
      },
    },
  });
  charts.push(chart);
}

function scatterPercents(points, key) {
  return points
    .map((point) => point[key])
    .filter((value) => Number.isFinite(value))
    .map((value) => value * 100);
}

function scatterDomain(values, floor, ceiling) {
  // Default window, extended when a point plus marker padding would be clipped.
  const pad = 3;
  let min = floor;
  let max = ceiling;
  const finite = values.filter((value) => Number.isFinite(value));
  if (!finite.length) return { min, max };
  const low = Math.min(...finite);
  const high = Math.max(...finite);
  if (low - pad < min) min = low - pad;
  if (high + pad > max) max = high + pad;
  return { min, max };
}

function scatterSet(label, points, color, pointStyle, rotation, radius) {
  return {
    type: "scatter",
    label,
    data: points,
    backgroundColor: color,
    pointStyle,
    pointRotation: rotation,
    pointBorderColor: "#f6f6f3",
    pointBorderWidth: 1.5,
    pointRadius: radius,
    pointHoverRadius: radius + 2,
    pointHitRadius: 6,
  };
}

function pointToXY(point) {
  return {
    x: point.win_pct * 100,
    y: point.avg_capacity_pct * 100,
    school: point.school,
    slug: point.slug,
    record: point.record,
  };
}

function renderValuations() {
  if (valuationsPayload) {
    paintValuations();
    return;
  }
  const token = ++valuationsToken;
  fill(view,
    h("h1", { class: "page-title", text: "Power football valuations" }),
    h("p", { class: "loading", text: "Loading valuations…" })
  );
  loadValuations(token);
}

async function loadValuations(token) {
  let body;
  try {
    const response = await fetch("/api/valuations");
    body = await response.json();
    if (token !== valuationsToken || currentRoute().name !== "valuations") return;
    if (!response.ok || body.error) {
      view.replaceChildren(h("div", { class: "error" }, [
        h("h2", { text: "No valuations to show" }),
        h("p", { text: body.message || "Valuations could not be loaded. Figures were not filled in." }),
      ]));
      return;
    }
  } catch (_error) {
    if (token !== valuationsToken || currentRoute().name !== "valuations") return;
    view.replaceChildren(h("div", { class: "error" }, [
      h("h2", { text: "No valuations to show" }),
      h("p", { text: "Valuations could not be loaded. Figures were not filled in." }),
    ]));
    return;
  }
  valuationsPayload = body;
  if (currentRoute().name === "valuations") paintValuations();
}

function paintValuations() {
  const data = valuationsPayload;
  const schools = Array.isArray(data.schools) ? data.schools : [];
  const sort = valuationView.sort === "nil" ? "nil" : "valuation";
  const conference = valuationView.conference;
  const reorder = valuationReorder;
  valuationReorder = false;
  const previous = reorder ? captureValuationTops() : null;
  const ordered = sortedValuations(schools, sort)
    .filter((row) => conference === "all" || row.conference === conference);
  const sublede = sort === "nil"
    ? "Sorted by estimated football roster cost. Movement arrows stay with the valuation sort, where they compare The Athletic's July 2025 ranks."
    : "Sorted by The Athletic's July 2026 valuation. Arrows show how many spots a school moved from their July 2025 ranking.";

  fill(view,
    h("h1", { class: "page-title", text: "Power football valuations" }),
    h("p", { class: "page-note", text: sublede }),
    h("div", { class: "filter-bar val-toolbar" }, [
      segment("Sort", [
        ["valuation", "Valuation"],
        ["nil", "NIL budget"],
      ], sort, (value) => {
        valuationView.sort = value;
        valuationReorder = true;
        paintValuations();
      }),
      chips("Conference", VALUATION_CONFERENCES, conference, (value) => {
        valuationView.conference = value;
        valuationReorder = true;
        paintValuations();
      }),
      h("button", {
        class: "export-btn",
        type: "button",
        text: "Export CSV",
        onclick: () => exportFootballValuationsCsv(ordered),
      }),
    ]),
    h("p", { class: "muted val-count", "aria-live": "polite", text: valuationCount(ordered, conference) }),
    ordered.length
      ? h("div", { class: "val-board", "data-sort": sort }, [
          valuationHead(),
          ...ordered.map((row, index) => valuationRow(row, index, sort)),
        ])
      : h("p", { class: "empty", text: "No schools in that conference." }),
    valuationFootnote(data.sources || {})
  );
  if (reorder) {
    if (previous && previous.size) flipValuationRows(previous);
    motionCounts(view);
    return;
  }
  if (!motionFromRender) {
    motionSwap(view);
    motionLists(view, false);
    motionCounts(view);
  }
}

function valuationHead() {
  return h("div", { class: "val-head" }, [
    h("span", { text: "Rank" }),
    h("span", { text: "" }),
    h("span", { text: "School" }),
    h("span", { text: "Valuation" }),
    h("span", { text: "NIL budget" }),
  ]);
}

function valuationRow(row, index, sort) {
  const known = lookupSchool(row.school);
  const logoSchool = {
    school: row.school,
    logo: known && known.logo,
    color: (known && known.color) || "#1e3a5f",
    abbreviation: known && known.abbreviation,
  };
  const rankText = sort === "valuation" && Number.isFinite(row.valuation_rank)
    ? String(row.valuation_rank)
    : String(index + 1);
  const showMove = sort === "valuation";
  const inner = [
    h("div", { class: "val-rank" }, [
      h("span", { class: "val-rank-num", text: rankText }),
      showMove ? movementNode(rankChangeSpots(row)) : null,
    ]),
    mark(logoSchool, 44),
    h("div", { class: "val-school" }, [
      h("strong", { text: row.school }),
      h("p", { text: row.conference || "—" }),
    ]),
    h("div", { class: "val-money val-valuation" }, [
      h("span", { class: "val-k", text: "Valuation" }),
      h("strong", countProps(formatValuation(row.valuation_usd), Number.isFinite(row.valuation_usd) ? {
        key: `val:${row.school}`,
        value: row.valuation_usd,
        kind: "usd",
      } : null)),
    ]),
    h("div", { class: "val-money val-nil" }, [
      h("span", { class: "val-k", text: "NIL" }),
      h("strong", countProps(formatNil(row.nil_budget_usd), Number.isFinite(row.nil_budget_usd) ? {
        key: `nil:${row.school}`,
        value: row.nil_budget_usd,
        kind: "nil",
      } : null)),
      row.nil_is_estimate ? h("span", { class: "val-est", text: "est." }) : null,
    ]),
  ];
  const props = {
    class: "val-row",
    "data-school": row.school || "",
  };
  if (known && known.slug) {
    props.href = `#/schools/${encodeURIComponent(known.slug)}/revenue`;
    return h("a", props, inner);
  }
  return h("div", props, inner);
}

function valuationFootnote(sources) {
  const valuation = sources.valuation || {};
  const prior = sources.prior_valuation || {};
  const nil = sources.nil || {};
  return h("p", { class: "val-footnote" }, [
    document.createTextNode("Valuations are "),
    sourceLink(valuation.url, "The Athletic's July 2026"),
    document.createTextNode(" estimated football program values (hypothetical sale prices), movement is against their "),
    sourceLink(prior.url, "July 2025 list"),
    document.createTextNode(", and NIL is "),
    sourceLink(nil.url, "nil-ncaa.com"),
    document.createTextNode("'s estimated football roster cost for 2026-27, not school-audited."),
    nil.methodology_url
      ? document.createTextNode(" ")
      : null,
    nil.methodology_url ? sourceLink(nil.methodology_url, "NIL methodology") : null,
    nil.methodology_url ? document.createTextNode(".") : null,
  ]);
}

function sourceLink(href, text) {
  if (!href) return document.createTextNode(text);
  return h("a", {
    href,
    target: "_blank",
    rel: "noopener noreferrer",
    text,
  });
}

function sortedValuations(schools, sort) {
  const rows = schools.slice();
  if (sort === "nil") {
    rows.sort((a, b) => {
      const aMissing = !Number.isFinite(a.nil_budget_usd);
      const bMissing = !Number.isFinite(b.nil_budget_usd);
      if (aMissing !== bMissing) return aMissing ? 1 : -1;
      if (a.nil_budget_usd !== b.nil_budget_usd) return b.nil_budget_usd - a.nil_budget_usd;
      return String(a.school || "").localeCompare(String(b.school || ""));
    });
    return rows;
  }
  rows.sort((a, b) => {
    const ar = Number.isFinite(a.valuation_rank) ? a.valuation_rank : 1e9;
    const br = Number.isFinite(b.valuation_rank) ? b.valuation_rank : 1e9;
    if (ar !== br) return ar - br;
    const av = Number.isFinite(a.valuation_usd) ? a.valuation_usd : -1;
    const bv = Number.isFinite(b.valuation_usd) ? b.valuation_usd : -1;
    if (av !== bv) return bv - av;
    return String(a.school || "").localeCompare(String(b.school || ""));
  });
  return rows;
}

function rankChangeSpots(row) {
  if (Number.isFinite(row.rank_change_spots)) return row.rank_change_spots;
  if (Number.isFinite(row.prior_valuation_rank) && Number.isFinite(row.valuation_rank)) {
    return row.prior_valuation_rank - row.valuation_rank;
  }
  return null;
}

function movementNode(spots) {
  if (spots == null) {
    return h("span", {
      class: "val-move flat",
      text: "—",
      "aria-label": "Valuation rank change is not in the file",
    });
  }
  if (spots === 0) {
    return h("span", {
      class: "val-move flat",
      "aria-label": "No change from the 2025 valuation ranking",
    }, [
      h("span", { class: "val-dash" }),
    ]);
  }
  const up = spots > 0;
  const spotsMoved = Math.abs(spots);
  const unit = spotsMoved === 1 ? "spot" : "spots";
  const label = up
    ? `Up ${spotsMoved} ${unit} from the 2025 valuation ranking`
    : `Down ${spotsMoved} ${unit} from the 2025 valuation ranking`;
  return h("span", { class: up ? "val-move up" : "val-move down", "aria-label": label }, [
    arrowSvg(up),
    document.createTextNode(String(spotsMoved)),
  ]);
}

function arrowSvg(up) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", up
    ? "M8 2.2 12.4 7.4H9.5V13.8H6.5V7.4H3.6Z"
    : "M8 13.8 3.6 8.6H6.5V2.2H9.5V8.6H12.4Z");
  svg.append(path);
  return svg;
}

function valuationCount(rows, conference) {
  const noun = rows.length === 1 ? "school" : "schools";
  if (conference === "all") return `${rows.length} ${noun}`;
  return `${rows.length} ${conference} ${noun}`;
}

function lookupSchool(name) {
  const key = String(name || "").toLowerCase();
  return payload.schools.find((school) => school.school.toLowerCase() === key) || null;
}

function formatValuation(usd) {
  if (!Number.isFinite(usd)) return "—";
  const n = Math.round(usd);
  if (Math.abs(n) >= 1000000000) {
    const tenths = Math.round(n / 10000000);
    const sign = tenths < 0 ? "−" : "";
    const abs = Math.abs(tenths);
    const whole = Math.floor(abs / 100);
    const frac = String(abs % 100).padStart(2, "0");
    return `${sign}$${whole}.${frac}B`;
  }
  const millions = Math.round(n / 1000000);
  const sign = millions < 0 ? "−" : "";
  return `${sign}$${Math.abs(millions)}M`;
}

function formatNil(usd) {
  if (!Number.isFinite(usd)) return "—";
  const tenths = Math.round(usd / 100000);
  const sign = tenths < 0 ? "−" : "";
  const abs = Math.abs(tenths);
  const whole = Math.floor(abs / 10);
  const frac = abs % 10;
  return `${sign}$${whole}.${frac}M`;
}

function chips(label, options, current, onPick) {
  return h("div", { class: "chips", role: "group", "aria-label": label }, options.map(([value, text]) =>
    h("button", {
      type: "button",
      text,
      "aria-pressed": current === value ? "true" : "false",
      onclick: () => onPick(value),
    })
  ));
}

function renderError(message) {
  banner.hidden = true;
  view.replaceChildren(h("div", { class: "error" }, [
    h("h2", { text: "No attendance data to show" }),
    h("p", { text: message }),
  ]));
}

function destroyCharts() {
  charts.forEach((chart) => chart.destroy());
  charts = [];
}

function chartAnimation() {
  if (reduceMotionQuery.matches) return false;
  return { duration: 380, easing: "easeOutQuart" };
}

function segment(label, options, current, onPick) {
  return h("div", { class: "segment", role: "group", "aria-label": label }, options.map(([value, text]) =>
    h("button", {
      type: "button",
      text,
      "aria-pressed": current === value ? "true" : "false",
      onclick: () => onPick(value),
    })
  ));
}

function stat(value, label) {
  return h("div", { class: "stat" }, [h("b", { text: value }), h("span", { text: label })]);
}

const PLATE_LIGHT = [255, 255, 255];
const PLATE_INK = [17, 20, 24];
const logoPlates = new Map();
const logoPlateLoads = new Map();

function mark(school, _size) {
  const node = h("div", { class: "mark" });
  if (!school.logo) {
    paintMonogram(node, school);
    return node;
  }
  node.classList.add("mark-logo");
  if (logoPlates.get(school.logo) === "dark") node.classList.add("on-dark");
  const image = h("img", { alt: "", src: school.logo });
  image.addEventListener("error", () => {
    image.remove();
    paintMonogram(node, school);
  });
  node.append(image);
  const plateReady = () => {
    if (!node.classList.contains("mark-logo")) return;
    if (!node.isConnected) {
      if (node.dataset.plateWait === "1") return;
      node.dataset.plateWait = "1";
      queueMicrotask(() => {
        delete node.dataset.plateWait;
        if (node.isConnected) plateReady();
      });
      return;
    }
    revealLogo(node, image);
  };
  if (logoPlates.has(school.logo)) plateReady();
  else {
    settleLogoPlate(school.logo).then((plate) => {
      if (!node.classList.contains("mark-logo")) return;
      node.classList.toggle("on-dark", plate === "dark");
      plateReady();
    });
  }
  return node;
}

const logoQueue = [];
let logoFlush = false;

function revealLogo(node, image) {
  const start = () => {
    if (!node.isConnected) {
      if (node.dataset.logoWait === "1") return;
      node.dataset.logoWait = "1";
      queueMicrotask(() => {
        delete node.dataset.logoWait;
        if (node.isConnected) start();
      });
      return;
    }
    if (!node.classList.contains("mark-logo") || node.dataset.logoIn === "1") return;
    logoQueue.push({ node, image });
    if (logoFlush) return;
    logoFlush = true;
    queueMicrotask(flushLogos);
  };
  if (image.complete && image.naturalWidth > 0) start();
  else if (!image.complete) image.addEventListener("load", start, { once: true });
}

function flushLogos() {
  logoFlush = false;
  const batch = logoQueue.splice(0);
  const visible = [];
  const hidden = [];
  const viewport = window.innerHeight;
  for (let i = 0; i < batch.length; i += 1) {
    const item = batch[i];
    if (!item.node.isConnected || !item.node.classList.contains("mark-logo") || item.node.dataset.logoIn === "1") continue;
    const rect = item.node.getBoundingClientRect();
    if (rect.bottom > 0 && rect.top < viewport) visible.push(item);
    else hidden.push(item);
  }
  for (let i = 0; i < visible.length; i += 1) fadeLogo(visible[i]);
  if (!hidden.length) return;
  if (reduceMotion() || !motionApi) {
    for (let i = 0; i < hidden.length; i += 1) fadeLogo(hidden[i]);
    return;
  }
  motionApi.inView(hidden.map((item) => item.node), (node) => {
    for (let i = 0; i < hidden.length; i += 1) {
      if (hidden[i].node === node) fadeLogo(hidden[i]);
    }
  });
}

function fadeLogo(item) {
  const node = item.node;
  const image = item.image;
  if (!node.isConnected || !node.classList.contains("mark-logo") || node.dataset.logoIn === "1") return;
  node.dataset.logoIn = "1";
  node.classList.add("plate-ready");
  if (reduceMotion() || !motionApi) {
    image.style.opacity = "";
    return;
  }
  motionApi.animate(image, { opacity: [0, 1] }, { duration: 0.24, ease: "easeOut" });
}

function paintMonogram(node, school) {
  node.classList.remove("mark-logo", "on-dark", "plate-ready");
  node.style.background = school.color || "#1e3a5f";
  node.style.color = textOn(school.color);
  node.textContent = initials(school);
}

function settleLogoPlate(url) {
  if (logoPlates.has(url)) return Promise.resolve(logoPlates.get(url));
  if (!logoPlateLoads.has(url)) {
    logoPlateLoads.set(url, measureLogoPlate(url).then((plate) => {
      logoPlates.set(url, plate);
      return plate;
    }));
  }
  return logoPlateLoads.get(url);
}

function measureLogoPlate(url) {
  return loadProbe(probeLogoUrl(url)).then((img) => {
    try {
      const pixels = opaquePixels(img);
      if (!pixels.length) return "light";
      const light = plateScore(pixels, PLATE_LIGHT);
      const ink = plateScore(pixels, PLATE_INK);
      return choosePlate(light, ink);
    } catch (_error) {
      return "light";
    }
  }).catch(() => "light");
}

function probeLogoUrl(url) {
  const match = /\/(\d+)\.png(?:[?#].*)?$/i.exec(url || "");
  if (!match) return url;
  return `https://a.espncdn.com/i/teamlogos/ncaa/500/${match[1]}.png`;
}

function loadProbe(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      reject(new Error("timeout"));
    }, 4000);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      reject(new Error("load"));
    };
    img.crossOrigin = "anonymous";
    img.src = src;
  });
}

function opaquePixels(img) {
  const size = 48;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;
  const pixels = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 80) continue;
    pixels.push([data[i], data[i + 1], data[i + 2]]);
  }
  return pixels;
}

function plateScore(pixels, plate) {
  const ratios = pixels.map((pixel) => contrastRatio(pixel, plate)).sort((a, b) => a - b);
  const readable = ratios.filter((ratio) => ratio >= 3).length / ratios.length;
  return { readable, median: ratios[Math.floor(ratios.length / 2)] };
}

function choosePlate(light, ink) {
  if (Math.abs(light.median - ink.median) <= 0.35) {
    if (Math.abs(light.readable - ink.readable) <= 0.05) return "light";
    return light.readable >= ink.readable ? "light" : "dark";
  }
  return light.median > ink.median ? "light" : "dark";
}

function contrastRatio(rgb, plate) {
  const left = relativeLum(rgb);
  const right = relativeLum(plate);
  const lighter = Math.max(left, right);
  const darker = Math.min(left, right);
  return (lighter + 0.05) / (darker + 0.05);
}

function relativeLum(rgb) {
  return (0.2126 * channelLum(rgb[0])) + (0.7152 * channelLum(rgb[1])) + (0.0722 * channelLum(rgb[2]));
}

function channelLum(value) {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function initials(school) {
  if (school.abbreviation) return school.abbreviation.slice(0, 4);
  return school.school.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
}

function textOn(hex) {
  const raw = (hex || "").replace("#", "");
  if (raw.length < 6) return "#f8fafc";
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  const luminance = (0.299 * r) + (0.587 * g) + (0.114 * b);
  return luminance > 160 ? "#1c1915" : "#f8fafc";
}

function capacityLine(school) {
  if (school.capacity == null) return "Max capacity not reported";
  const place = [school.stadium, school.city, school.state].filter(Boolean).join(", ");
  return `Max capacity ${formatInt(school.capacity)}${place ? ` · ${school.stadium}` : ""}`;
}

function stadiumLine(school) {
  const place = [school.city, school.state].filter(Boolean).join(", ");
  if (school.capacity == null) {
    return `${school.stadium || "Home stadium"} · max capacity not reported${place ? ` · ${place}` : ""}`;
  }
  return `${school.stadium || "Home stadium"} · max capacity ${formatInt(school.capacity)}${place ? ` · ${place}` : ""}`;
}

function statusLabel(status) {
  if (status === "reported") return "Reported";
  if (status === "not_played") return "Not yet played";
  return "Attendance not reported";
}

function resultText(game) {
  if (!game.result) return game.attendance_status === "not_played" ? "Scheduled" : "—";
  const entered = game.entered_record ? ` · entered ${game.entered_record}` : "";
  if (game.home_points == null || game.away_points == null) return `${game.result}${entered}`;
  return `${game.result} ${game.home_points}-${game.away_points}${entered}`;
}

function flagLabel(kind) {
  if (kind === "draws_above_record") return "Draws above record";
  if (kind === "soft_crowd_for_record") return "Soft crowd";
  return "";
}

function omittedSummary(omitted) {
  return omitted.slice(0, 8).map((row) => `${row.school} (${row.reasons[0]})`).join("; ")
    + (omitted.length > 8 ? "…" : ".");
}

function schoolMatches(school, query) {
  return [school.school, school.mascot, school.conference, school.abbreviation, school.stadium, school.arena]
    .filter(Boolean)
    .some((value) => value.toLowerCase().includes(query));
}

function formatInt(value) {
  return new Intl.NumberFormat("en-US").format(value);
}

function formatMaybeInt(value) {
  if (value == null) return "—";
  return formatInt(Math.round(value));
}

function signedCrowd(value) {
  const rounded = Math.round(value);
  const text = formatInt(Math.abs(rounded));
  if (rounded > 0) return `+${text}`;
  if (rounded < 0) return `−${text}`;
  return text;
}

function formatYearList(years) {
  const labels = years.map(String);
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}`;
}

function formatPct(fraction) {
  if (fraction == null) return "—";
  const value = Math.round(fraction * 1000) / 10;
  return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`;
}

function formatStat(value) {
  if (value == null) return "—";
  return Number(value).toFixed(2);
}

function signedPoints(residual) {
  const points = residual * 100;
  const rounded = Math.round(points * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${rounded > 0 ? "+" : ""}${text} pts`;
}

function formatDate(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "America/New_York",
  }).format(date);
}

function slugify(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function reduceMotion() {
  return reduceMotionQuery.matches;
}

function motionShellKey(route) {
  if (route.name === "school") return `school:${route.slug}:${route.view || "attendance"}`;
  return route.name;
}

function motionViewKey(route) {
  if (route.name === "school") return `${motionShellKey(route)}:${filters.span}`;
  return motionShellKey(route);
}

function motionSwap(node) {
  if (!node || reduceMotion() || !motionApi) return;
  motionApi.animate(node, {
    opacity: [0, 1],
    transform: ["translateY(8px)", "translateY(0px)"],
  }, { duration: 0.3, ease: "easeOut" });
}

function motionLists(root, withOpacity) {
  if (!root || reduceMotion() || !motionApi) return;
  const cards = root.querySelectorAll(".grid > .card");
  if (cards.length) staggerNodes(cards, withOpacity);
  const lists = root.querySelectorAll(".loyal-list, .outlier-grid, .val-board");
  for (let i = 0; i < lists.length; i += 1) {
    const kids = lists[i].querySelectorAll(":scope > .loyal-row, :scope > .outlier, :scope > .val-row");
    if (kids.length) staggerNodes(kids, withOpacity);
  }
  const bodies = root.querySelectorAll(".table-wrap:not(.fit-table) > table > tbody");
  for (let i = 0; i < bodies.length; i += 1) {
    const rows = bodies[i].querySelectorAll(":scope > tr");
    if (rows.length) staggerNodes(rows, withOpacity);
  }
}

function staggerNodes(nodes, withOpacity) {
  const batch = [];
  const cap = 8;
  if (nodes.length <= 12) {
    const count = Math.min(nodes.length, 12);
    for (let i = 0; i < count; i += 1) batch.push(nodes[i]);
  } else {
    const viewport = window.innerHeight;
    for (let i = 0; i < nodes.length && batch.length < cap; i += 1) {
      const rect = nodes[i].getBoundingClientRect();
      if (rect.bottom > 0 && rect.top < viewport) batch.push(nodes[i]);
    }
    if (!batch.length) {
      for (let i = 0; i < cap && i < nodes.length; i += 1) batch.push(nodes[i]);
    }
  }
  if (!batch.length) return;
  const values = withOpacity
    ? { opacity: [0, 1], transform: ["translateY(8px)", "translateY(0px)"] }
    : { transform: ["translateY(6px)", "translateY(0px)"] };
  motionApi.animate(batch, values, {
    duration: 0.26,
    ease: "easeOut",
    delay: motionApi.stagger(0.018),
  });
}

function afterPartial(node) {
  if (motionFromRender || !node) return;
  motionSwap(node);
  motionLists(node, false);
  motionCounts(node);
}

function applyCount(props, spec) {
  if (!spec || !Number.isFinite(Number(spec.value))) return;
  props["data-count"] = spec.key;
  props["data-count-value"] = String(spec.value);
  props["data-count-kind"] = spec.kind || "int";
}

function countProps(text, spec) {
  const props = { text };
  applyCount(props, spec);
  return props;
}

function motionCounts(root) {
  if (!root) return;
  const nodes = root.querySelectorAll("[data-count]");
  const jobs = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const key = node.getAttribute("data-count");
    const kind = node.getAttribute("data-count-kind") || "int";
    const target = Number(node.getAttribute("data-count-value"));
    node.removeAttribute("data-count");
    node.removeAttribute("data-count-kind");
    node.removeAttribute("data-count-value");
    if (!key || countedStats.has(key) || !Number.isFinite(target) || target === 0) continue;
    if (node.closest("[aria-live]")) continue;
    jobs.push({ node, key, kind, target, finalText: node.textContent });
  }
  if (!jobs.length) return;
  if (reduceMotion() || !motionApi) {
    for (let i = 0; i < jobs.length; i += 1) countedStats.add(jobs[i].key);
    return;
  }
  const viewport = window.innerHeight;
  const hidden = [];
  for (let i = 0; i < jobs.length; i += 1) {
    const rect = jobs[i].node.getBoundingClientRect();
    if (rect.bottom > 0 && rect.top < viewport) playCount(jobs[i]);
    else hidden.push(jobs[i]);
  }
  if (!hidden.length) return;
  motionApi.inView(hidden.map((job) => job.node), (node) => {
    for (let i = 0; i < hidden.length; i += 1) {
      if (hidden[i].node === node) playCount(hidden[i]);
    }
  });
}

function playCount(job) {
  if (!job.node.isConnected || countedStats.has(job.key)) return;
  countedStats.add(job.key);
  const renderValue = (value) => renderCount(job.kind, value);
  job.node.textContent = renderValue(0);
  const controls = motionApi.animate(0, job.target, {
    duration: 0.4,
    ease: "easeOut",
    onUpdate: (latest) => {
      job.node.textContent = renderValue(latest);
    },
  });
  const finish = () => {
    if (job.node.isConnected) job.node.textContent = job.finalText;
  };
  if (controls && controls.finished && typeof controls.finished.then === "function") controls.finished.then(finish);
  else window.setTimeout(finish, 420);
}

function renderCount(kind, value) {
  if (kind === "pct") return formatPct(value);
  if (kind === "pct-full") return `${formatPct(value)} full`;
  if (kind === "usd") return formatValuation(value);
  if (kind === "nil") return formatNil(value);
  return formatInt(Math.round(value));
}

function captureValuationTops() {
  const map = new Map();
  const rows = view.querySelectorAll(".val-row");
  for (let i = 0; i < rows.length; i += 1) {
    const id = rows[i].getAttribute("data-school");
    if (id) map.set(id, rows[i].getBoundingClientRect().top);
  }
  return map;
}

function flipValuationRows(previous) {
  if (reduceMotion() || !motionApi) return;
  const rows = view.querySelectorAll(".val-row");
  const animated = [];
  const fresh = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const id = row.getAttribute("data-school");
    if (!id || !previous.has(id)) {
      fresh.push(row);
      continue;
    }
    const delta = previous.get(id) - row.getBoundingClientRect().top;
    if (delta > 0.5 || delta < -0.5) animated.push({ row, delta });
  }
  for (let i = 0; i < animated.length; i += 1) {
    const item = animated[i];
    const controls = motionApi.animate(item.row, {
      transform: [`translateY(${item.delta}px)`, "translateY(0px)"],
    }, { duration: 0.34, ease: "easeOut" });
    const clear = () => {
      if (item.row.isConnected) item.row.style.transform = "";
    };
    if (controls && controls.finished && typeof controls.finished.then === "function") {
      controls.finished.then(() => requestAnimationFrame(clear));
    } else {
      window.setTimeout(clear, 380);
    }
  }
  if (fresh.length) staggerNodes(fresh, true);
}

function fill(node, ...children) {
  node.replaceChildren(...children.filter((child) => child != null));
}

function kicker(text) {
  return h("p", { class: "kicker", "aria-hidden": "true", text });
}

// Technical detail stays one click away instead of in the reading path.
function howItWorks(title, children) {
  return h("details", { class: "how" }, [h("summary", { text: title }), ...children]);
}

function kpiStrip(schools, options) {
  const withFill = schools.filter((school) => school.avg_capacity_pct != null);
  const withCrowd = schools.filter((school) => school.avg_home_attendance != null);
  const avgFill = withFill.length
    ? withFill.reduce((sum, school) => sum + Number(school.avg_capacity_pct), 0) / withFill.length
    : null;
  const topFill = withFill.slice().sort((a, b) => b.avg_capacity_pct - a.avg_capacity_pct)[0];
  const topCrowd = withCrowd.slice().sort((a, b) => b.avg_home_attendance - a.avg_home_attendance)[0];
  const pills = [
    kpiPill(String(schools.length), "Programs tracked"),
    kpiPill(avgFill == null ? "—" : formatPct(avgFill), "Avg fill %"),
    kpiPill(topFill ? `${formatPct(topFill.avg_capacity_pct)} · ${topFill.school}` : "—", "Highest fill %"),
    kpiPill(topCrowd ? `${formatInt(Math.round(topCrowd.avg_home_attendance))} · ${topCrowd.school}` : "—", "Biggest avg crowd"),
  ];
  if (options && options.fill === false) {
    pills[1] = kpiPill(withCrowd.length ? formatInt(Math.round(withCrowd.reduce((sum, school) => sum + school.avg_home_attendance, 0) / withCrowd.length)) : "—", "Avg crowd");
  }
  return h("div", { class: "kpi-strip" }, pills);
}

function kpiPill(value, label) {
  return h("div", { class: "kpi-pill" }, [
    h("span", { text: label }),
    h("strong", { text: value }),
  ]);
}

function kpiCallout(value, label) {
  return h("div", { class: "kpi-callout" }, [
    h("b", { text: value }),
    h("span", { text: label }),
  ]);
}

function slopeCallout(analysis) {
  const text = analysis.slope_capacity_points_per_10_win_points || "";
  const match = /([0-9]+(?:\.[0-9]+)?)\s+percentage points/.exec(text);
  if (match) return `${match[1]} pts / 10 win pts`;
  return text || "—";
}

function conferenceSelect(options, current, onPick) {
  const select = h("select", {
    class: "filter-select",
    "aria-label": "Conference",
    onchange: (event) => onPick(event.target.value),
  }, options.map(([value, text]) => h("option", { value, text })));
  select.value = current;
  return select;
}

function restoreSearchFocus() {
  const field = view.querySelector(".search");
  if (!field) return;
  field.focus();
  const end = field.value.length;
  field.setSelectionRange(end, end);
}

function groupSchoolsByConference(schools) {
  const order = [];
  const map = new Map();
  schools.forEach((school) => {
    const name = school.conference || "Independent";
    if (!map.has(name)) {
      map.set(name, { conference: name, tier: school.tier, schools: [] });
      order.push(name);
    }
    map.get(name).schools.push(school);
  });
  order.sort((a, b) => {
    const left = map.get(a);
    const right = map.get(b);
    const rank = conferenceBoardRank(left) - conferenceBoardRank(right);
    if (rank) return rank;
    return a.localeCompare(b);
  });
  return order.map((name) => map.get(name));
}

function conferenceBoardRank(section) {
  const name = String(section.conference || "");
  const football = ["SEC", "Big Ten", "Big 12", "ACC"];
  const fi = football.indexOf(name);
  if (fi !== -1) return fi;
  if (section.tier === "Power 4" || section.tier === "Power") {
    if (/southeastern|SEC/i.test(name)) return 0;
    if (/big ten/i.test(name)) return 1;
    if (/big 12/i.test(name)) return 2;
    if (/atlantic coast|ACC/i.test(name)) return 3;
    return 8;
  }
  if (section.tier === "Big East / A-10" || /big east/i.test(name) || /atlantic 10/i.test(name)) return 12;
  return 40;
}

function sortBoardSchools(schools, key, dir) {
  const sign = dir === "asc" ? 1 : -1;
  return schools.slice().sort((a, b) => {
    const result = compareBoard(a, b, key);
    if (result) return result * sign;
    return String(a.school || "").localeCompare(String(b.school || ""));
  });
}

function compareBoard(a, b, key) {
  if (key === "team") return String(a.school || "").localeCompare(String(b.school || ""));
  if (key === "conf") return String(a.conference || "").localeCompare(String(b.conference || ""));
  if (key === "record") return (b.win_pct || 0) - (a.win_pct || 0) > 0 ? -1 : (a.win_pct || 0) === (b.win_pct || 0) ? 0 : 1;
  if (key === "venue") {
    const av = a.capacity == null ? -1 : a.capacity;
    const bv = b.capacity == null ? -1 : b.capacity;
    return av === bv ? 0 : av < bv ? -1 : 1;
  }
  if (key === "crowd") return compareNullable(a.avg_home_attendance, b.avg_home_attendance);
  if (key === "fill") return compareNullable(a.avg_capacity_pct, b.avg_capacity_pct);
  if (key === "last") return compareNullable(a.last_home_attendance, b.last_home_attendance);
  if (key === "rank") {
    const ar = a.public_rank == null ? 999 : a.public_rank;
    const br = b.public_rank == null ? 999 : b.public_rank;
    return ar === br ? 0 : ar < br ? -1 : 1;
  }
  return 0;
}

function compareNullable(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return a === b ? 0 : a < b ? -1 : 1;
}

function boardSortKey() {
  if (document.body.dataset.sport === "basketball") return basketballFilters.boardSort || "crowd";
  return filters.boardSort || "fill";
}

function boardSortDir() {
  if (document.body.dataset.sport === "basketball") return basketballFilters.boardDir || "desc";
  return filters.boardDir || "desc";
}

function toggleBoardSort(key, football) {
  const state = football ? filters : basketballFilters;
  if (state.boardSort === key) state.boardDir = state.boardDir === "asc" ? "desc" : "asc";
  else {
    state.boardSort = key;
    state.boardDir = key === "team" || key === "conf" ? "asc" : "desc";
  }
  if (football) renderHome();
  else if (typeof paintBasketballHome === "function") {
    const season = basketballSeasonRow && basketballSeasonRow(currentRoute().season);
    const cached = season && basketballPayloads.get(season.season);
    if (cached) paintBasketballHome(cached);
  }
}

function numericBoardCol(key) {
  return key === "rank" || key === "crowd" || key === "fill" || key === "last";
}

function fillHeatStyle(fraction) {
  if (fraction == null || !Number.isFinite(Number(fraction))) {
    return { bg: "transparent", fg: "#64748b", pct: 0 };
  }
  const pct = Number(fraction) * (Number(fraction) > 1.5 ? 1 : 100);
  const stops = [
    [40, [59, 130, 246]],
    [55, [103, 169, 207]],
    [65, [197, 216, 234]],
    [75, [232, 237, 242]],
    [85, [243, 211, 196]],
    [92, [239, 138, 98]],
    [100, [217, 72, 72]],
    [110, [185, 28, 28]],
  ];
  let rgb = stops[0][1];
  if (pct <= stops[0][0]) rgb = stops[0][1];
  else if (pct >= stops[stops.length - 1][0]) rgb = stops[stops.length - 1][1];
  else {
    for (let i = 1; i < stops.length; i += 1) {
      if (pct <= stops[i][0]) {
        const [p0, c0] = stops[i - 1];
        const [p1, c1] = stops[i];
        const t = (pct - p0) / (p1 - p0);
        rgb = c0.map((channel, index) => Math.round(channel + (c1[index] - channel) * t));
        break;
      }
    }
  }
  const bg = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  const lum = (0.299 * rgb[0]) + (0.587 * rgb[1]) + (0.114 * rgb[2]);
  return { bg, fg: lum > 160 ? "#0f172a" : "#ffffff", pct };
}

function fillHeatBadge(fraction) {
  const heat = fillHeatStyle(fraction);
  return h("span", {
    class: "heat-badge",
    style: `background:${heat.bg};color:${heat.fg}`,
    text: fraction == null ? "—" : formatPct(fraction),
  });
}

function fillHeatCell(fraction) {
  if (fraction == null) return h("span", { class: "muted", text: "—" });
  const heat = fillHeatStyle(fraction);
  const width = Math.max(4, Math.min(100, heat.pct));
  return h("div", { class: "heat-cell" }, [
    h("span", { class: "heat-bar", "aria-hidden": "true" }, [
      h("span", { style: `width:${width}%;background:${heat.bg}` }),
    ]),
    fillHeatBadge(fraction),
  ]);
}

function fillMeter(fraction) {
  if (fraction == null) return h("span", { class: "fill-meter", "aria-hidden": "true" });
  const heat = fillHeatStyle(fraction);
  const width = Math.max(4, Math.min(100, heat.pct));
  return h("span", { class: "fill-meter", "aria-hidden": "true" }, [
    h("span", { style: `width:${width}%` }),
  ]);
}

function percentileRank(value, values) {
  const pool = values.filter((item) => item != null && Number.isFinite(Number(item))).map(Number);
  if (value == null || !pool.length) return null;
  if (pool.length === 1) return 50;
  const below = pool.filter((item) => item < Number(value)).length;
  return Math.max(1, Math.min(99, Math.round((below / (pool.length - 1)) * 98) + 1));
}

function percentilePanel(school, schools) {
  const nationalFill = percentileRank(school.avg_capacity_pct, schools.map((row) => row.avg_capacity_pct));
  const conferenceFill = percentileRank(
    school.avg_capacity_pct,
    schools.filter((row) => row.conference === school.conference).map((row) => row.avg_capacity_pct)
  );
  const nationalCrowd = percentileRank(school.avg_home_attendance, schools.map((row) => row.avg_home_attendance));
  return h("section", { class: "percentile-panel" }, [
    h("h3", { text: "Percentile ranks from this season's loaded programs" }),
    percentileRow("National fill %", nationalFill),
    percentileRow("Conference fill %", conferenceFill),
    percentileRow("National avg attendance", nationalCrowd),
  ]);
}

function percentileRow(label, value) {
  const tone = value == null ? "mid" : value >= 80 ? "hot" : value <= 34 ? "cold" : "mid";
  const width = value == null ? 0 : value;
  return h("div", { class: "pct-row" }, [
    h("span", { class: "pct-label", text: label }),
    h("div", { class: "pct-track" }, [
      h("span", { class: "pct-fill", style: `width:${width}%` }),
    ]),
    h("span", { class: `pct-circle ${tone}`, text: value == null ? "—" : String(value) }),
  ]);
}

function capacityDataset(capacity, length) {
  if (capacity == null || !length) {
    return { label: "Capacity", data: [], borderColor: "transparent", pointRadius: 0 };
  }
  return {
    label: "Capacity",
    data: Array.from({ length }, () => capacity),
    borderColor: "#94a3b8",
    borderDash: [5, 4],
    borderWidth: 1.5,
    pointRadius: 0,
    fill: false,
    tension: 0,
  };
}

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function downloadCsv(filename, rows) {
  const csv = rows.map((row) => row.map(csvEscape).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function exportFootballCsv(schools, season) {
  const rows = [["Rk", "Team", "Conference", "Record", "Venue", "Capacity", "Avg Crowd", "Fill %", "Last Home", "Last Opponent", "Last Date"]];
  sortBoardSchools(schools, filters.boardSort, filters.boardDir).forEach((school, index) => {
    rows.push([
      index + 1,
      school.school,
      school.conference,
      school.record,
      school.stadium,
      school.capacity,
      school.avg_home_attendance == null ? "" : Math.round(school.avg_home_attendance),
      school.avg_capacity_pct == null ? "" : (school.avg_capacity_pct * 100).toFixed(1),
      school.last_home_attendance_status === "reported" ? school.last_home_attendance : "",
      school.last_home_opponent || "",
      school.last_home_date || "",
    ]);
  });
  downloadCsv(`ncaa-football-attendance-${season}.csv`, rows);
}

function exportBasketballCsv(schools, season) {
  const rows = [["Rk", "Team", "Conference", "Record", "Venue", "Capacity", "Avg Crowd", "Fill %", "Last Home", "Last Opponent", "Last Date"]];
  sortBoardSchools(schools, basketballFilters.boardSort, basketballFilters.boardDir).forEach((school, index) => {
    rows.push([
      index + 1,
      school.school,
      school.conference,
      school.record,
      school.arena,
      school.capacity,
      school.avg_home_attendance == null ? "" : Math.round(school.avg_home_attendance),
      school.avg_capacity_pct == null ? "" : (school.avg_capacity_pct * 100).toFixed(1),
      school.last_home_attendance_status === "reported" ? school.last_home_attendance : "",
      school.last_home_opponent || "",
      school.last_home_date || "",
    ]);
  });
  downloadCsv(`ncaa-basketball-attendance-${season}.csv`, rows);
}

function exportFootballValuationsCsv(rows) {
  const csv = [["School", "Conference", "Valuation USD", "NIL USD", "Valuation rank"]];
  rows.forEach((row) => {
    csv.push([row.school, row.conference, row.valuation_usd, row.nil_budget_usd, row.valuation_rank]);
  });
  downloadCsv("ncaa-football-valuations.csv", csv);
}

function exportBasketballValuationsCsv(rows) {
  const csv = [["School", "Conference", "Valuation USD", "Revenue USD", "NIL", "NIL kind"]];
  rows.forEach((row) => {
    csv.push([
      row.school,
      row.conference,
      Number.isFinite(row.valuation_usd) ? row.valuation_usd : "",
      Number.isFinite(row.revenue_usd) ? row.revenue_usd : "",
      row.nil_kind === "cbs_range" ? row.cbs_range : (row.nil_budget_usd || ""),
      row.nil_kind || "",
    ]);
  });
  downloadCsv("ncaa-basketball-valuations.csv", csv);
}

function h(tag, props, children) {
  const node = document.createElement(tag);
  Object.entries(props || {}).forEach(([key, value]) => {
    if (value == null) return;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "style") node.setAttribute("style", value);
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  });
  (children || []).filter((child) => child != null).forEach((child) => node.append(child));
  return node;
}
