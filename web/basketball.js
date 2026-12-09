/* Men's Division I basketball home attendance and basketball valuations.
   The football pages stay in app.js. This file renders #/basketball and #/basketball/valuations. */

const SITE_NAME = "NCAA Attendance Tracker";
const footballFooter = document.getElementById("footer-logo").textContent;

const basketballPayloads = new Map();
const basketballSchools = new Map();
let basketballIndex = null;
let basketballToken = 0;

const basketballFilters = { query: "", tier: "all", sort: "attendance" };

const BASKETBALL_TIERS = [
  ["all", "All D1"],
  ["Power", "Power"],
  ["Big East / A-10", "Big East / A-10"],
  ["Mid-major", "Mid-major"],
];

const BASKETBALL_TIER_COPY = {
  Power: ["Power", "ACC, Big Ten, Big 12, and SEC."],
  "Big East / A-10": ["Big East and Atlantic 10", "Big East and Atlantic 10."],
  "Mid-major": [
    "Mid-major",
    "Every other Division I conference, using ESPN's name for that season.",
  ],
};

function applySportChrome(sport, seasonYear) {
  document.body.dataset.sport = sport;
  const wordmark = document.querySelector(".wordmark");
  const schoolsLink = document.querySelector('[data-nav="home"]');
  const valuationsLink = document.querySelector('[data-nav="valuations"]');
  const footer = document.getElementById("footer-logo");
  const routeName = currentRoute().name;
  const onValuations = routeName === "valuations" || routeName === "basketball-valuations";
  const footballLink = document.querySelector('[data-sport="football"]');
  const basketballLink = document.querySelector('[data-sport="basketball"]');
  if (valuationsLink) {
    valuationsLink.setAttribute("href", sport === "basketball" ? "#/basketball/valuations" : "#/valuations");
  }
  if (footballLink) footballLink.setAttribute("href", onValuations ? "#/valuations" : "#/");
  if (basketballLink) basketballLink.setAttribute("href", onValuations ? "#/basketball/valuations" : "#/basketball");
  document.querySelectorAll("[data-sport]").forEach((link) => {
    if (link.dataset.sport === sport) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  if (sport === "basketball") {
    const href = seasonYear ? `#/basketball/${seasonYear}` : "#/basketball";
    wordmark.textContent = SITE_NAME;
    wordmark.setAttribute("href", href);
    if (schoolsLink) schoolsLink.setAttribute("href", href);
    footer.textContent = "Men's basketball logos are the URLs ESPN publishes on each team. Showing them here does not grant rights to the marks.";
    banner.hidden = true;
    banner.replaceChildren();
    return;
  }
  wordmark.textContent = SITE_NAME;
  wordmark.setAttribute("href", "#/");
  if (schoolsLink) schoolsLink.setAttribute("href", "#/");
  footer.textContent = footballFooter;
}

function renderBasketballRoute(route) {
  destroyCharts();
  const year = route.season || null;
  applySportChrome("basketball", year);
  setNav("home");
  const page = route.name === "basketball-school"
    ? `basketball:${route.slug}:${year || "current"}`
    : `basketball:${year || "current"}:${basketballFilters.tier}:${basketballFilters.sort}`;
  const pageChanged = lastPage && page !== lastPage;
  if (pageChanged) scrollByPage.set(lastPage, window.scrollY);
  lastPage = page;
  lastShellKey = page;
  lastMotionKey = page;
  const token = ++basketballToken;
  const cachedSeason = basketballIndex ? basketballSeasonRow(route.season) : null;
  if (route.name === "basketball-school") {
    const cached = cachedSeason && basketballSchools.get(`${route.slug}:${cachedSeason.season}`);
    if (cached) paintBasketballSchool(cached, cachedSeason.season);
    else {
      fill(view, h("p", { class: "loading", text: "Loading home games…" }));
      loadBasketballSchool(route, token);
    }
  } else {
    const cached = cachedSeason && basketballPayloads.get(cachedSeason.season);
    if (cached) paintBasketballHome(cached);
    else {
      fill(view, h("p", { class: "loading", text: "Loading basketball…" }));
      loadBasketballHome(route, token);
    }
  }
  if (pageChanged) {
    window.scrollTo({ top: traversing ? scrollByPage.get(page) || 0 : 0, behavior: "instant" });
  }
  view.focus({ preventScroll: true });
}

async function loadBasketballHome(route, token) {
  try {
    await ensureBasketballIndex(token);
  } catch (error) {
    if (token !== basketballToken) return;
    renderError(error.message);
    return;
  }
  if (token !== basketballToken) return;
  const season = basketballSeasonRow(route.season);
  if (!season) {
    renderError("No ESPN basketball cache is available for that season. Attendance is not fabricated.");
    return;
  }
  let payload = basketballPayloads.get(season.season);
  if (!payload) {
    fill(view, h("p", { class: "loading", text: `Loading ${season.label} home attendance…` }));
    try {
      payload = await fetchBasketball(`/api/basketball/season?year=${season.season}`);
    } catch (error) {
      if (token !== basketballToken) return;
      renderError(error.message);
      return;
    }
    if (token !== basketballToken) return;
    basketballPayloads.set(season.season, payload);
  }
  paintBasketballHome(payload);
}

function paintBasketballHome(payload) {
  const meta = payload.meta;
  const schools = Object.fromEntries(payload.schools.map((school) => [school.slug, school]));
  const sections = (payload.orders[basketballFilters.sort] || payload.orders.attendance)
    .map((section) => {
      const visible = section.slugs
        .map((slug) => schools[slug])
        .filter(Boolean)
        .filter((school) => basketballFilters.tier === "all" || school.tier === basketballFilters.tier)
        .filter((school) => !basketballQuery() || schoolMatches(school, basketballQuery()));
      return { ...section, schools: visible };
    })
    .filter((section) => section.schools.length);

  document.title = `NCAA Attendance Tracker · Men's basketball · ${meta.label}`;
  seasonLabel.textContent = basketballChromeLine(meta, payload.attendance);

  const tierSeen = new Set();
  const blocks = [];
  sections.forEach((section) => {
    if (!tierSeen.has(section.tier)) {
      tierSeen.add(section.tier);
      const copy = BASKETBALL_TIER_COPY[section.tier] || [section.tier, ""];
      blocks.push(h("div", { class: "tier-block" }, [
        h("h2", { text: copy[0] }),
        h("p", { class: "tier-note", text: copy[1] }),
      ]));
    }
    const anchor = "bball-" + slugify(section.conference);
    const count = `${section.schools.length} school${section.schools.length === 1 ? "" : "s"}`;
    const showAvg = !basketballQuery() && section.avg_home_attendance != null;
    const aside = showAvg ? `${count} · avg ${formatInt(Math.round(section.avg_home_attendance))}` : count;
    blocks.push(h("section", { class: "conference", id: anchor }, [
      h("h3", {}, [
        document.createTextNode(section.conference),
        h("span", { text: aside }),
      ]),
      h("div", { class: "grid" }, section.schools.map((school) => basketballCard(school, meta.season))),
    ]));
  });

  const jumps = sections.map((section) => h("button", {
    type: "button",
    text: section.conference,
    onclick: () => document.getElementById("bball-" + slugify(section.conference))?.scrollIntoView({ behavior: "smooth", block: "start" }),
  }));

  const sortLine = basketballFilters.sort === "record"
    ? "Sorted by season record, then school."
    : basketballFilters.sort === "name"
      ? "Sorted by school name."
      : "Sorted by average home attendance. A dash means ESPN did not report a crowd.";

  fill(view,
    kicker("Men's basketball"),
    h("h1", { class: "lede", text: "Home crowds for every Division I program." }),
    h("p", { class: "sublede", text: `${meta.label}. ${sortLine}` }),
    h("div", { class: "toolbar" }, [
      h("input", {
        class: "search",
        type: "search",
        placeholder: "Search schools",
        value: basketballFilters.query,
        "aria-label": "Search schools",
        oninput: (event) => {
          basketballFilters.query = event.target.value;
          paintBasketballHome(payload);
          const field = view.querySelector(".search");
          if (field) {
            field.focus();
            const end = field.value.length;
            field.setSelectionRange(end, end);
          }
        },
      }),
      segment("Season", basketballSeasonChoices(), meta.season, (value) => {
        location.hash = `#/basketball/${value}`;
      }),
      segment("Tier", BASKETBALL_TIERS, basketballFilters.tier, (value) => {
        basketballFilters.tier = value;
        paintBasketballHome(payload);
      }),
      segment("Sort", [
        ["attendance", "Attendance"],
        ["record", "Record"],
        ["name", "Name"],
      ], basketballFilters.sort, (value) => {
        basketballFilters.sort = value;
        paintBasketballHome(payload);
      }),
    ]),
    jumps.length ? h("nav", { class: "jumps", "aria-label": "Conferences" }, jumps) : null,
    blocks.length ? h("div", {}, blocks) : h("p", { class: "empty", text: "No schools match that search." }),
    h("p", { class: "muted", text: basketballFootLine(meta, payload.attendance) }),
    howItWorks("Which games count", [
      h("p", { text: meta.attendance_note }),
      h("p", { text: "Arena name and maximum capacity are the building those counted home games are played in. Capacities are sourced, most of them from the Wikipedia list of Division I basketball arenas, and from a school athletics site when that list names a different building or an older capacity. A fill percentage is reported attendance divided by that capacity. A figure over 100% is shown as reported. A capacity that could not be verified is left blank." }),
    ]),
  );
  motionLists(view, true);
  motionCounts(view);
}

function basketballCard(school, seasonYear) {
  const missing = school.unreported_home_games
    ? h("span", { class: "pill warn", text: `${school.unreported_home_games} not reported` })
    : null;
  const avgText = basketballAvgValue(school);
  const lastText = basketballLastValue(school);
  const scope = `bball:${seasonYear}:${school.slug}`;
  return h("a", {
    class: "card",
    href: `#/basketball/schools/${encodeURIComponent(school.slug)}/${seasonYear}`,
    style: `--rail:${school.color}`,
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
      missing,
    ]),
    h("p", { class: "capacity", text: basketballCapacityLine(school), title: arenaSourceTitle(school) }),
    h("div", { class: "pins" }, [
      pin("Season avg", avgText, basketballAvgMeta(school), {
        value: avgText === "—" ? null : { key: `${scope}:avg`, value: Number(school.avg_home_attendance), kind: "int" },
        meta: basketballFillCount(school, scope),
      }),
      pin("Last home", lastText, basketballLastMeta(school), {
        value: lastText === "—" ? null : { key: `${scope}:last`, value: Number(school.last_home_attendance), kind: "int" },
      }),
    ]),
  ]);
}

function basketballAvgValue(school) {
  if (school.avg_home_attendance == null) return "—";
  return formatInt(Math.round(school.avg_home_attendance));
}

function basketballAvgMeta(school) {
  if (!school.reported_home_games) {
    if (school.unreported_home_games || school.last_home_attendance_status === "not_reported") return "Not reported";
    return "Awaiting attendance";
  }
  if (school.avg_capacity_pct != null) return `${formatPct(school.avg_capacity_pct)} full`;
  if (school.unreported_home_games) {
    return `${school.reported_home_games} reported · ${school.unreported_home_games} not reported`;
  }
  return `${school.reported_home_games} reported`;
}

function basketballFillCount(school, scope) {
  const meta = basketballAvgMeta(school);
  if (school.avg_capacity_pct == null || !String(meta).endsWith("% full")) return null;
  return { key: `${scope}:fill`, value: Number(school.avg_capacity_pct), kind: "pct-full" };
}

function basketballCapacityLine(school) {
  if (school.capacity == null) {
    return school.arena ? `${school.arena} · max capacity not reported` : "Max capacity not reported";
  }
  return `Max capacity ${formatInt(school.capacity)}${school.arena ? ` · ${school.arena}` : ""}`;
}

function basketballArenaLine(school) {
  const place = [school.city, school.state].filter(Boolean).join(", ");
  const name = school.arena || "Home arena";
  if (school.capacity == null) {
    return `${name} · max capacity not reported${place ? ` · ${place}` : ""}`;
  }
  return `${name} · max capacity ${formatInt(school.capacity)}${place ? ` · ${place}` : ""}`;
}

function arenaSourceTitle(school) {
  return school.arena_source ? `Source: ${school.arena_source}` : null;
}

function basketballLastValue(school) {
  if (school.last_home_attendance_status !== "reported" || school.last_home_attendance == null) return "—";
  return formatInt(school.last_home_attendance);
}

function basketballLastMeta(school) {
  const opponent = school.last_home_opponent ? `vs ${school.last_home_opponent}` : "";
  const when = formatDate(school.last_home_date);
  if (school.last_home_attendance_status === "reported") {
    return [opponent, when].filter(Boolean).join(" · ") || "Reported";
  }
  if (school.last_home_attendance_status === "not_reported") {
    return ["Not reported", opponent].filter(Boolean).join(" · ");
  }
  return "Awaiting attendance";
}

async function loadBasketballSchool(route, token) {
  try {
    await ensureBasketballIndex(token);
  } catch (error) {
    if (token !== basketballToken) return;
    renderError(error.message);
    return;
  }
  if (token !== basketballToken) return;
  const season = basketballSeasonRow(route.season);
  if (!season) {
    renderError("No ESPN basketball cache is available for that season. Attendance is not fabricated.");
    return;
  }
  const key = `${route.slug}:${season.season}`;
  let detail = basketballSchools.get(key);
  if (!detail) {
    fill(view, h("p", { class: "loading", text: "Loading home games…" }));
    try {
      detail = await fetchBasketball(`/api/basketball/school/${encodeURIComponent(route.slug)}?year=${season.season}`);
    } catch (error) {
      if (token !== basketballToken) return;
      renderError(error.message);
      return;
    }
    if (token !== basketballToken) return;
    basketballSchools.set(key, detail);
  }
  paintBasketballSchool(detail, season.season);
}

function paintBasketballSchool(detail, seasonYear) {
  const school = detail.school;
  const meta = detail.meta;
  document.title = `NCAA Attendance Tracker · ${school.school} basketball · ${meta.label}`;
  seasonLabel.textContent = basketballChromeLine(meta, null);
  const games = school.home_games || [];
  const gaps = games.filter((game) => game.attendance_status !== "reported");
  fill(view,
    h("a", { class: "back", href: `#/basketball/${seasonYear}`, text: "All schools" }),
    h("div", { class: "school-head", style: `--rail:${school.color}` }, [
      mark(school, 84),
      h("div", {}, [
        h("p", { class: "school-conf", text: `${school.conference} · ${school.tier}` }),
        h("h2", { text: school.school }),
        h("div", { class: "pills" }, [
          h("span", { class: "pill", text: school.record || "Record unavailable" }),
          school.mascot ? h("span", { class: "pill quiet", text: school.mascot }) : null,
        ]),
        h("p", { class: "capacity", text: basketballArenaLine(school), title: arenaSourceTitle(school) }),
        school.off_arena_count ? h("p", { class: "muted", text: offArenaNote(school) }) : null,
        h("div", { class: "pins" }, [
          pin("Season avg", basketballAvgValue(school), basketballAvgMeta(school), {
            value: basketballAvgValue(school) === "—" ? null : { key: `bball-school:${seasonYear}:${school.slug}:avg`, value: Number(school.avg_home_attendance), kind: "int" },
            meta: basketballFillCount(school, `bball-school:${seasonYear}:${school.slug}`),
          }),
          pin("Last home", basketballLastValue(school), basketballLastMeta(school)),
        ]),
      ]),
    ]),
    h("div", { class: "range-bar" }, [
      segment("Season", basketballSeasonChoices(), seasonYear, (value) => {
        location.hash = `#/basketball/schools/${encodeURIComponent(school.slug)}/${value}`;
      }),
    ]),
    h("section", { class: "panel" }, [
      h("h3", { text: "Home attendance by opponent" }),
      h("p", { class: "muted", text: "The line skips a game ESPN did not report. A missing crowd is not drawn as zero." }),
      h("div", { class: "chart-wrap" }, [h("canvas", { id: "attendance-chart" })]),
      gaps.length
        ? h("ul", { class: "badge-list" }, gaps.map((game) => h("li", {}, [
            h("span", {
              class: "pill warn",
              text: `${formatDate(game.date)} · ${game.opponent} · Attendance not reported`,
            }),
          ])))
        : games.length
          ? h("p", { class: "muted", text: "Every counted home game has a reported attendance." })
          : null,
    ]),
    h("section", { class: "panel" }, [
      h("h3", { text: "Home games" }),
      games.length
        ? h("div", { class: "table-wrap" }, [basketballGameTable(games)])
        : h("p", { text: "No own-arena home games against a Division I opponent are in this season." }),
    ]),
  );
  drawBasketballChart(school, games);
  motionSwap(view);
}

function offArenaNote(school) {
  const names = [];
  (school.off_arena_games || []).forEach((game) => {
    if (game.venue && !names.includes(game.venue)) names.push(game.venue);
  });
  const count = school.off_arena_count;
  const where = names.length ? ` (${names.slice(0, 2).join("; ")}${names.length > 2 ? "…" : ""})` : "";
  const verb = count === 1 ? "was" : "were";
  return `${count} game${count === 1 ? "" : "s"} at another building${where} ${verb} left out. Only the home arena is counted.`;
}

function basketballGameTable(games) {
  return h("table", {}, [
    h("thead", {}, [h("tr", {}, [
      h("th", { text: "Date" }),
      h("th", { text: "Opponent" }),
      h("th", { text: "Result" }),
      h("th", { class: "num", text: "Attendance" }),
      h("th", { class: "num", text: "Capacity" }),
      h("th", { text: "Status" }),
    ])]),
    h("tbody", {}, games.map((game) => h("tr", {}, [
      h("td", { text: formatDate(game.date) }),
      h("td", { text: game.season_type === "postseason" ? `${game.opponent} · postseason` : game.opponent }),
      h("td", { text: basketballResult(game) }),
      h("td", { class: "num", text: game.attendance_status === "reported" ? formatInt(game.attendance) : "—" }),
      h("td", { class: "num", text: game.capacity_pct == null ? "—" : formatPct(game.capacity_pct) }),
      h("td", {}, [h("span", {
        class: game.attendance_status === "reported" ? "pill" : "pill warn",
        text: game.attendance_status === "reported" ? "Reported" : "Attendance not reported",
      })]),
    ]))),
  ]);
}

function basketballResult(game) {
  if (!game.result) return "—";
  if (game.home_points == null || game.away_points == null) return game.result;
  return `${game.result} ${game.home_points}-${game.away_points}`;
}

function drawBasketballChart(school, games) {
  const canvas = document.getElementById("attendance-chart");
  if (!canvas || typeof Chart === "undefined") {
    canvas?.replaceWith(h("p", { text: "The chart library did not load. The table below still lists every home game." }));
    return;
  }
  const reported = games.some((game) => game.attendance_status === "reported");
  if (!games.length || !reported) {
    canvas.replaceWith(h("p", {
      text: games.length
        ? "No reported attendance to plot. Games without a crowd are listed below and are not drawn as zero."
        : "No home games to plot.",
    }));
    return;
  }
  const chart = new Chart(canvas, {
    type: "line",
    data: {
      labels: games.map((game) => [formatDate(game.date), game.opponent]),
      datasets: [{
        label: "Attendance",
        data: games.map((game) => (game.attendance_status === "reported" ? game.attendance : null)),
        borderColor: school.color,
        backgroundColor: school.color,
        borderWidth: 2,
        pointBackgroundColor: school.color,
        pointBorderColor: "#f6f6f3",
        pointBorderWidth: 2,
        pointRadius: 4,
        pointHoverRadius: 6,
        spanGaps: false,
        tension: 0,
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
              const game = games[context.dataIndex];
              if (!game || game.attendance_status !== "reported") return "Attendance not reported";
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
        x: {
          grid: { display: false },
          ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
        },
      },
    },
  });
  charts.push(chart);
}

function basketballSeasonChoices() {
  const seasons = (basketballIndex && basketballIndex.seasons) || [];
  const current = basketballIndex && basketballIndex.current_season;
  return seasons
    .slice()
    .sort((a, b) => b.season - a.season)
    .map((row) => {
      let text = row.label;
      if (row.season === current) text = "This season";
      else if (row.season === current - 1) text = "Last season";
      return [row.season, text];
    });
}

function basketballSeasonRow(requested) {
  const seasons = (basketballIndex && basketballIndex.seasons) || [];
  if (requested) return seasons.find((row) => row.season === requested) || null;
  const current = basketballIndex.current_season;
  return seasons.find((row) => row.season === current) || seasons[0] || null;
}

async function ensureBasketballIndex(token) {
  if (basketballIndex) return basketballIndex;
  const body = await fetchBasketball("/api/basketball");
  if (token != null && token !== basketballToken) return body;
  basketballIndex = body;
  return body;
}

async function fetchBasketball(url) {
  let response;
  try {
    response = await fetch(url);
  } catch (_error) {
    throw new Error("Basketball attendance could not be loaded. If you are serving the site, check that it is still running.");
  }
  const body = await response.json();
  if (!response.ok || body.error) {
    throw new Error(body.message || "The basketball cache could not be loaded.");
  }
  return body;
}

function basketballQuery() {
  return basketballFilters.query.trim().toLowerCase();
}

function basketballChromeLine(meta, attendance) {
  const through = meta.through_date ? `through ${formatBasketballDate(meta.through_date)}` : "no completed games yet";
  const state = meta.in_progress ? "in progress" : "completed";
  const crowds = attendance ? ` · ${formatInt(attendance.reported)} reported` : "";
  return `Men's basketball · ${meta.label} · ${state} · ${through}${crowds} · ESPN`;
}

function basketballFootLine(meta, attendance) {
  const reported = attendance ? attendance.reported : meta.reported_games;
  const missing = attendance ? attendance.not_reported : meta.unreported_games;
  const zero = attendance && attendance.zero ? ` ${attendance.zero} of those were an ESPN 0, which is not an empty arena.` : "";
  return `${meta.team_count} Division I teams. ${formatInt(reported)} own-arena home games have a crowd. ${formatInt(missing)} do not.${zero}`;
}

function formatBasketballDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "America/New_York",
  }).format(date);
}

const basketballValuationView = { sort: "valuation", tier: "all", conference: "all" };
let basketballValuationsPayload = null;
let basketballValuationsToken = 0;
let basketballValuationReorder = false;

const BASKETBALL_VALUATION_TIERS = [
  ["all", "All"],
  ["Power", "Power"],
  ["Big East / A-10", "Big East / A-10"],
];

const BASKETBALL_VALUATION_CONFERENCES = [
  ["all", "All"],
  ["ACC", "ACC"],
  ["Big Ten", "Big Ten"],
  ["Big 12", "Big 12"],
  ["SEC", "SEC"],
  ["Big East", "Big East"],
  ["Atlantic 10", "A-10"],
];

const BASKETBALL_VALUATION_SORTS = [
  ["valuation", "Valuation"],
  ["nil", "NIL"],
  ["revenue", "Revenue"],
];

function renderBasketballValuations() {
  destroyCharts();
  applySportChrome("basketball");
  setNav("valuations");
  const page = basketballValuationPageKey();
  const pageChanged = lastPage && page !== lastPage;
  if (pageChanged) scrollByPage.set(lastPage, window.scrollY);
  lastPage = page;
  lastShellKey = page;
  lastMotionKey = page;
  document.title = "NCAA Attendance Tracker · Basketball valuations";
  seasonLabel.textContent = "Men's basketball · Power, Big East, Atlantic 10 · valuations";
  if (basketballValuationsPayload) {
    paintBasketballValuations();
  } else {
    const token = ++basketballValuationsToken;
    fill(view,
      kicker("Valuations"),
      h("h1", { class: "lede", text: "What each listed men's basketball program is worth." }),
      h("p", { class: "loading", text: "Loading valuations…" })
    );
    loadBasketballValuations(token);
  }
  if (pageChanged) window.scrollTo({ top: traversing ? scrollByPage.get(page) || 0 : 0, behavior: "instant" });
  view.focus({ preventScroll: true });
}

function basketballValuationPageKey() {
  const viewState = basketballValuationView;
  return `basketball:valuations:${viewState.sort}:${viewState.tier}:${viewState.conference}`;
}

async function loadBasketballValuations(token) {
  let body;
  try {
    const response = await fetch("/api/basketball/valuations");
    body = await response.json();
    if (token !== basketballValuationsToken || currentRoute().name !== "basketball-valuations") return;
    if (!response.ok || body.error) {
      view.replaceChildren(h("div", { class: "error" }, [
        h("h2", { text: "No valuations to show" }),
        h("p", { text: body.message || "Valuations could not be loaded. Figures were not filled in." }),
      ]));
      return;
    }
  } catch (_error) {
    if (token !== basketballValuationsToken || currentRoute().name !== "basketball-valuations") return;
    view.replaceChildren(h("div", { class: "error" }, [
      h("h2", { text: "No valuations to show" }),
      h("p", { text: "Valuations could not be loaded. Figures were not filled in." }),
    ]));
    return;
  }
  basketballValuationsPayload = body;
  if (currentRoute().name === "basketball-valuations") paintBasketballValuations();
}

function paintBasketballValuations() {
  const data = basketballValuationsPayload;
  const schools = Array.isArray(data.schools) ? data.schools : [];
  const sort = basketballValuationSort();
  const tier = basketballValuationView.tier;
  const conference = basketballValuationView.conference;
  const reorder = basketballValuationReorder;
  basketballValuationReorder = false;
  const previous = reorder ? captureValuationTops() : null;
  const ordered = sortedBasketballValuations(schools, sort)
    .filter((row) => tier === "all" || row.tier === tier)
    .filter((row) => conference === "all" || row.conference === conference);

  fill(view,
    kicker("Valuations"),
    h("h1", { class: "lede", text: "What each listed men's basketball program is worth." }),
    h("p", { class: "sublede", text: basketballValuationSublede(sort) }),
    h("div", { class: "toolbar val-toolbar val-mbb-toolbar" }, [
      segment("Sort", BASKETBALL_VALUATION_SORTS, sort, (value) => {
        basketballValuationView.sort = value;
        basketballValuationReorder = true;
        paintBasketballValuations();
      }),
      chips("Tier", BASKETBALL_VALUATION_TIERS, tier, (value) => {
        basketballValuationView.tier = value;
        if (value !== "all") basketballValuationView.conference = "all";
        basketballValuationReorder = true;
        paintBasketballValuations();
      }),
      chips("Conference", BASKETBALL_VALUATION_CONFERENCES, conference, (value) => {
        basketballValuationView.conference = value;
        if (value !== "all") basketballValuationView.tier = "all";
        basketballValuationReorder = true;
        paintBasketballValuations();
      }),
    ]),
    h("p", { class: "muted val-count", "aria-live": "polite", text: basketballValuationCount(ordered, tier, conference) }),
    ordered.length
      ? h("div", { class: "val-board val-mbb", "data-sort": sort }, [
          basketballValuationHead(),
          ...ordered.map((row, index) => basketballValuationRow(row, index, sort)),
        ])
      : h("p", { class: "empty", text: "No schools in that filter." }),
    basketballValuationFootnote(data.sources || {})
  );
  if (reorder) {
    if (previous && previous.size) flipValuationRows(previous);
    return;
  }
  motionSwap(view);
  motionLists(view, false);
}

function basketballValuationSort() {
  const sort = basketballValuationView.sort;
  if (sort === "nil" || sort === "revenue") return sort;
  return "valuation";
}

function basketballValuationSublede(sort) {
  if (sort === "nil") {
    return "Sorted by the CBS Sports 2026-27 NIL range. Atlantic 10 rows have no CBS range, so they use the RosterIndex modeled budget and sort on that figure. The source sits on each NIL value.";
  }
  if (sort === "revenue") {
    return "Sorted by EADA FY2024-25 men's basketball revenue. A rev = exp mark means that filing's revenue equals its expenses.";
  }
  return "Sorted by the WSJ / Ryan Brewer 2024-25 valuation. Programs with no published value say “No public valuation” and sort last. This file has no prior-year rank, so movement arrows are not shown.";
}

function basketballValuationHead() {
  return h("div", { class: "val-head" }, [
    h("span", { text: "Rank" }),
    h("span", { text: "" }),
    h("span", { text: "School" }),
    h("span", { text: "Valuation" }),
    h("span", { text: "Revenue" }),
    h("span", { text: "NIL" }),
  ]);
}

function basketballValuationRow(row, index, sort) {
  const logoSchool = {
    school: row.school,
    logo: row.logo,
    color: row.color || "#1e3a5f",
    abbreviation: row.abbreviation,
  };
  const hasValuation = Number.isFinite(row.valuation_usd);
  const rankText = sort === "valuation"
    ? (Number.isFinite(row.valuation_rank) ? String(row.valuation_rank) : "—")
    : String(index + 1);
  const rankLabel = sort === "valuation" && !hasValuation
    ? "No published valuation rank"
    : null;
  const inner = [
    h("div", { class: "val-rank" }, [
      h("span", rankProps(rankText, rankLabel)),
    ]),
    mark(logoSchool, 44),
    h("div", { class: "val-school" }, [
      h("strong", { text: row.school }),
      h("p", { text: row.conference || "—" }),
    ]),
    basketballValuationMoney(row),
    basketballRevenueMoney(row),
    basketballNilMoney(row),
  ];
  const props = {
    class: "val-row",
    "data-school": row.school || "",
  };
  if (row.slug) {
    props.href = `#/basketball/schools/${encodeURIComponent(row.slug)}`;
    return h("a", props, inner);
  }
  return h("div", props, inner);
}

function rankProps(text, label) {
  const props = { class: "val-rank-num", text };
  if (label) props["aria-label"] = label;
  return props;
}

function basketballValuationMoney(row) {
  const hasValuation = Number.isFinite(row.valuation_usd);
  const text = hasValuation ? formatBasketballValuation(row.valuation_usd) : "No public valuation";
  const strong = { text };
  if (!hasValuation) strong.class = "val-missing";
  const children = [
    h("span", { class: "val-k", text: "Valuation" }),
    h("strong", strong),
  ];
  if (hasValuation) children.push(h("span", { class: "val-meta", text: "WSJ" }));
  return h("div", {
    class: "val-money val-valuation",
    "aria-label": hasValuation
      ? `WSJ / Ryan Brewer 2024-25 valuation ${text}`
      : "No public valuation",
  }, children);
}

function basketballRevenueMoney(row) {
  const exact = Number.isFinite(row.revenue_usd) ? formatExactDollars(row.revenue_usd) : "—";
  const allocated = row.revenue_equals_expenses === true;
  const children = [
    h("span", { class: "val-k", text: "Revenue" }),
    h("strong", { text: exact }),
    h("span", { class: "val-meta", text: "EADA" }),
  ];
  if (allocated) {
    children.push(h("span", { class: "val-meta", text: "rev = exp" }));
  }
  const label = allocated
    ? `EADA FY2024-25 men's basketball revenue ${exact}. Revenue equals expenses, which is allocation-style reporting, not a measured profit of zero.`
    : `EADA FY2024-25 men's basketball revenue ${exact}`;
  return h("div", { class: "val-money val-revenue", "aria-label": label }, children);
}

function basketballNilMoney(row) {
  const modeled = row.nil_kind === "rosterindex_modeled";
  const text = modeled ? formatBasketballMillions(row.nil_budget_usd) : formatCbsRange(row.cbs_range);
  const source = row.nil_source || {};
  const label = modeled
    ? `RosterIndex modeled 2026-27 NIL budget, ${text}. This is an estimate, not a reported budget.`
    : `CBS Sports 2026-27 NIL roster-cost range via nil-ncaa.com, ${text}.`;
  const meta = modeled
    ? h("span", { class: "val-meta" }, [
        h("span", { class: "val-est", text: "modeled" }),
        document.createTextNode(" · RosterIndex"),
      ])
    : h("span", { class: "val-meta", text: "CBS Sports" });
  if (source.url) meta.setAttribute("title", source.url);
  return h("div", { class: "val-money val-nil", "aria-label": label }, [
    h("span", { class: "val-k", text: "NIL" }),
    h("strong", { text: text || "—" }),
    meta,
  ]);
}

function basketballValuationFootnote(sources) {
  const valuation = sources.valuation || {};
  const cbs = sources.nil_cbs || {};
  const modeled = sources.nil_modeled || {};
  const revenue = sources.revenue || {};
  return h("p", { class: "val-footnote" }, [
    document.createTextNode("Valuations are the "),
    sourceLink(valuation.url, "WSJ / Ryan Brewer 2024-25"),
    document.createTextNode(" men's basketball program values. A program left off that list is shown as “No public valuation”; no value is filled in. NIL for programs with a published range is the "),
    sourceLink(cbs.url, "CBS Sports 2026-27 roster-cost range via nil-ncaa.com"),
    document.createTextNode(". Atlantic 10 programs have no CBS range, so those rows use the "),
    sourceLink(modeled.url, "RosterIndex"),
    document.createTextNode(" modeled 2026-27 budget and are tagged modeled. That figure is an estimate, not a reported budget, and it is not used for programs that have a CBS range. Revenue is "),
    sourceLink(revenue.url, "EADA FY2024-25"),
    document.createTextNode(" men's basketball revenue. A “rev = exp” mark means that school's reported revenue equals its reported expenses, which is allocation-style reporting."),
  ]);
}

function sortedBasketballValuations(schools, sort) {
  const rows = schools.slice();
  const name = (row) => String(row.school || "");
  if (sort === "nil") {
    rows.sort((a, b) => {
      const av = nilSortValue(a);
      const bv = nilSortValue(b);
      const aMissing = !Number.isFinite(av);
      const bMissing = !Number.isFinite(bv);
      if (aMissing !== bMissing) return aMissing ? 1 : -1;
      if (av !== bv) return bv - av;
      const ah = nilSortHigh(a, av);
      const bh = nilSortHigh(b, bv);
      if (ah !== bh) return bh - ah;
      return name(a).localeCompare(name(b));
    });
    return rows;
  }
  if (sort === "revenue") {
    rows.sort((a, b) => {
      const aMissing = !Number.isFinite(a.revenue_usd);
      const bMissing = !Number.isFinite(b.revenue_usd);
      if (aMissing !== bMissing) return aMissing ? 1 : -1;
      if (a.revenue_usd !== b.revenue_usd) return b.revenue_usd - a.revenue_usd;
      return name(a).localeCompare(name(b));
    });
    return rows;
  }
  rows.sort((a, b) => {
    const aMissing = !Number.isFinite(a.valuation_usd);
    const bMissing = !Number.isFinite(b.valuation_usd);
    if (aMissing !== bMissing) return aMissing ? 1 : -1;
    if (a.valuation_usd !== b.valuation_usd) return b.valuation_usd - a.valuation_usd;
    return name(a).localeCompare(name(b));
  });
  return rows;
}

function nilSortValue(row) {
  if (row.nil_kind === "cbs_range") return row.nil_range_low_usd;
  if (row.nil_kind === "rosterindex_modeled") return row.nil_budget_usd;
  return null;
}

function nilSortHigh(row, low) {
  if (row.nil_kind === "cbs_range" && Number.isFinite(row.nil_range_high_usd)) return row.nil_range_high_usd;
  return Number.isFinite(low) ? low : 0;
}

function basketballValuationCount(rows, tier, conference) {
  const noun = rows.length === 1 ? "program" : "programs";
  if (tier === "all" && conference === "all") return `${rows.length} ${noun}`;
  if (conference !== "all") return `${rows.length} ${conference} ${noun}`;
  return `${rows.length} ${tier} ${noun}`;
}

function formatCbsRange(range) {
  const match = /^(\d+)-(\d+)M$/.exec(range || "");
  if (!match) return range ? `$${range}` : "—";
  return `$${match[1]}–${match[2]}M`;
}

function formatBasketballValuation(usd) {
  if (!Number.isFinite(usd)) return "No public valuation";
  if (usd % 1000000 === 0) return formatValuation(usd);
  return formatExactDollars(usd);
}

function formatBasketballMillions(usd) {
  if (!Number.isFinite(usd)) return "—";
  const sign = usd < 0 ? "−" : "";
  const abs = Math.abs(usd);
  if (abs % 10000 !== 0) return sign + formatExactDollars(abs);
  const hundredths = Math.round(abs / 10000);
  const whole = Math.floor(hundredths / 100);
  const frac = hundredths % 100;
  if (frac === 0) return `${sign}$${whole}M`;
  if (frac % 10 === 0) return `${sign}$${whole}.${frac / 10}M`;
  return `${sign}$${whole}.${String(frac).padStart(2, "0")}M`;
}

function formatExactDollars(usd) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(usd);
}
