/* Men's Division I basketball home attendance.
   The football pages stay in app.js. This file only renders #/basketball. */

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
  const footer = document.getElementById("footer-logo");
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
      h("p", { text: "Arena capacity is not shown. ESPN does not publish it on the scoreboard, and a fill percentage would have to be guessed." }),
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
    h("div", { class: "pins" }, [
      pin("Season avg", avgText, basketballAvgMeta(school), {
        value: avgText === "—" ? null : { key: `${scope}:avg`, value: Number(school.avg_home_attendance), kind: "int" },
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
  if (school.unreported_home_games) {
    return `${school.reported_home_games} reported · ${school.unreported_home_games} not reported`;
  }
  return `${school.reported_home_games} reported`;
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
        h("p", { class: "muted", text: `${meta.label} home games at this team's arena.` }),
        school.off_arena_count ? h("p", { class: "muted", text: offArenaNote(school) }) : null,
        h("div", { class: "pins" }, [
          pin("Season avg", basketballAvgValue(school), basketballAvgMeta(school)),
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
      h("th", { text: "Status" }),
    ])]),
    h("tbody", {}, games.map((game) => h("tr", {}, [
      h("td", { text: formatDate(game.date) }),
      h("td", { text: game.season_type === "postseason" ? `${game.opponent} · postseason` : game.opponent }),
      h("td", { text: basketballResult(game) }),
      h("td", { class: "num", text: game.attendance_status === "reported" ? formatInt(game.attendance) : "—" }),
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
              return formatInt(game.attendance);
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
