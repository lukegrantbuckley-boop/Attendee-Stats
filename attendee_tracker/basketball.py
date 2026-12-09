"""Men's Division I basketball home attendance, from ESPN scoreboards.

Football stays on the College Football Data caches. Basketball is a separate
cache under ``data/basketball/{season}.json``. The season number is the year
the season ends, which is how ESPN labels it: 2027 is 2026-27.

A crowd counts only when all of these are true:

- The game is completed.
- ESPN did not mark it neutral-site.
- Both teams are in that season's Division I standings.
- The game was played at the home team's own arena.
- ESPN's attendance is a positive whole number.

A reported 0 is kept on the game as not reported. It is never averaged in
as an empty arena. Games at a different building (a downtown arena, a
football stadium, Madison Square Garden) are left out.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from datetime import date, timedelta

from attendee_tracker.basketball_arenas import capacity_percent, resolve_arena
from attendee_tracker.conferences import conference_key
from attendee_tracker.config import data_dir

# ESPN lists these four as Power. Big East and the Atlantic 10 are the
# second tier Luke asked for. Every other Division I conference is mid-major,
# including a revived Pac-12 and the Metro label ESPN uses for the MAAC.
POWER_CONFERENCES = (
    "atlantic coast conference",
    "big ten conference",
    "big 12 conference",
    "southeastern conference",
)
FEATURED_CONFERENCES = (
    "big east conference",
    "atlantic 10 conference",
)
_POWER_KEYS = set(POWER_CONFERENCES) | {"acc", "big ten", "big 12", "big twelve", "sec"}
_FEATURED_KEYS = set(FEATURED_CONFERENCES) | {"big east", "atlantic 10", "a-10"}

TIER_POWER = "Power"
TIER_FEATURED = "Big East / A-10"
TIER_MID = "Mid-major"

ATTENDANCE_NOTE = (
    "Attendance is the figure ESPN publishes on the men's Division I scoreboard. "
    "Only completed home games at the team's own arena against a Division I opponent are counted. "
    "Neutral-site games are excluded. An attendance of 0 is not reported and is left out of averages."
)

_SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


def basketball_dir():
    return data_dir() / "basketball"


def basketball_path(season: int):
    return basketball_dir() / f"{int(season)}.json"


def current_basketball_season(today: date | None = None) -> int:
    """ESPN's season year is the calendar year in which the season ends.

    July through December belong to the season that ends the next spring.
    January through June still belong to the season ending that spring.
    """
    day = today or date.today()
    if day.month >= 7:
        return day.year + 1
    return day.year


def season_label(season: int, espn_label: str | None = None) -> str:
    if espn_label and str(espn_label).strip():
        return str(espn_label).strip()
    return f"{season - 1}-{str(season)[-2:]}"


def season_dates(season: int, today: date | None = None) -> list[date]:
    """Late October through the national championship window, and not past today."""
    day = today or date.today()
    start = date(season - 1, 10, 25)
    end = min(day, date(season, 4, 20))
    if end < start:
        return []
    dates: list[date] = []
    cursor = start
    while cursor <= end:
        dates.append(cursor)
        cursor += timedelta(days=1)
    return dates


def tier_for(name: str | None) -> str:
    key = conference_key(name)
    if key in _POWER_KEYS:
        return TIER_POWER
    if key in _FEATURED_KEYS:
        return TIER_FEATURED
    return TIER_MID


def conference_sort_index(name: str | None) -> tuple[int, int, str]:
    label = (name or "Independent").strip() or "Independent"
    key = conference_key(label)
    if key in _POWER_KEYS:
        order = POWER_CONFERENCES
        rank = 0
    elif key in _FEATURED_KEYS:
        order = FEATURED_CONFERENCES
        rank = 1
    else:
        return (2, 0, label.casefold())
    for index, candidate in enumerate(order):
        if candidate == key:
            return (rank, index, label.casefold())
    return (rank, len(order), label.casefold())


def slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (name or "").casefold()).strip("-")
    return slug or "school"


def valid_slug(slug: str) -> bool:
    return bool(_SLUG_RE.fullmatch(slug or ""))


def css_color(value) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip().lstrip("#")
    if len(text) == 6 and all(char in "0123456789abcdefABCDEF" for char in text):
        return "#" + text.lower()
    if len(text) == 3 and all(char in "0123456789abcdefABCDEF" for char in text):
        return "#" + "".join(char * 2 for char in text.lower())
    return None


def parse_attendance(value) -> tuple[int | None, str | None]:
    """Return ``(attendance, unreported_reason)``.

    A positive whole number is the reported crowd. Zero is ESPN's 'not
    reported' and comes back as ``(None, "zero")``. Anything else unusable
    is ``(None, "missing")``. The number 0 is never returned.
    """
    if isinstance(value, bool) or value is None:
        return None, "missing"
    number: int | None
    if isinstance(value, int):
        number = value
    elif isinstance(value, float):
        if not value.is_integer():
            return None, "missing"
        number = int(value)
    elif isinstance(value, str):
        text = value.strip().replace(",", "")
        if not text.isdigit():
            return None, "missing"
        number = int(text)
    else:
        return None, "missing"
    if number < 0:
        return None, "missing"
    if number == 0:
        return None, "zero"
    return number, None


def parse_score(value) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return value if value >= 0 else None
    if isinstance(value, float) and value.is_integer() and value >= 0:
        return int(value)
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return None


def event_completed(event: dict) -> bool:
    status = (event.get("status") or {}).get("type") or {}
    if not isinstance(status, dict):
        return False
    return bool(status.get("completed")) or status.get("state") == "post"


def season_type_of(event: dict) -> str:
    season = event.get("season") or {}
    if not isinstance(season, dict):
        return "regular"
    slug = str(season.get("slug") or "").casefold()
    if slug in {"post-season", "postseason"} or season.get("type") == 3:
        return "postseason"
    if slug in {"preseason", "pre-season"} or season.get("type") == 1:
        return "preseason"
    return "regular"


def _id(value) -> str | None:
    if isinstance(value, bool) or value is None:
        return None
    text = str(value).strip()
    return text or None


def parse_standings(payload: dict) -> tuple[list[dict], list[dict], set[str], str | None]:
    """Conference list, team rows, Division I ids, and ESPN's season label."""
    children = payload.get("children") if isinstance(payload, dict) else None
    if not isinstance(children, list):
        raise ValueError("ESPN standings did not include Division I conferences.")
    label = None
    for child in children:
        standings = (child or {}).get("standings") or {}
        if standings.get("seasonDisplayName"):
            label = str(standings["seasonDisplayName"])
            break
    conferences: list[dict] = []
    teams: list[dict] = []
    seen: set[str] = set()
    for child in children:
        if not isinstance(child, dict) or not child.get("isConference", True):
            continue
        name = str(child.get("name") or "").strip()
        conference_id = _id(child.get("id"))
        if not name or not conference_id:
            continue
        conferences.append(
            {
                "id": conference_id,
                "name": name,
                "tier": tier_for(name),
            }
        )
        entries = ((child.get("standings") or {}).get("entries") or [])
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            team = entry.get("team") or {}
            team_id = _id(team.get("id"))
            if not team_id or team_id in seen:
                continue
            seen.add(team_id)
            stats = entry.get("stats") or []
            teams.append(
                {
                    "id": team_id,
                    "school": str(team.get("location") or team.get("displayName") or team_id).strip(),
                    "mascot": str(team.get("name") or "").strip() or None,
                    "abbreviation": str(team.get("abbreviation") or "").strip() or None,
                    "display_name": str(team.get("displayName") or "").strip() or None,
                    "conference_id": conference_id,
                    "conference": name,
                    "logo": _logo(team),
                    "color": None,
                    "alternate_color": None,
                    "venue_id": None,
                    "wins": _stat(stats, "wins"),
                    "losses": _stat(stats, "losses"),
                }
            )
    if not teams:
        raise ValueError("ESPN standings did not include any Division I teams.")
    conferences.sort(key=lambda row: conference_sort_index(row["name"]))
    return conferences, teams, seen, label


def _stat(stats, type_name: str) -> int | None:
    if not isinstance(stats, list):
        return None
    for stat in stats:
        if not isinstance(stat, dict) or stat.get("type") != type_name:
            continue
        value = stat.get("value")
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            continue
        return int(value)
    return None


def _logo(team: dict) -> str | None:
    logos = team.get("logos")
    if isinstance(logos, list):
        preferred = None
        for logo in logos:
            if not isinstance(logo, dict) or not logo.get("href"):
                continue
            rel = logo.get("rel") or []
            if "dark" in rel:
                continue
            if "default" in rel:
                return str(logo["href"])
            preferred = preferred or str(logo["href"])
        if preferred:
            return preferred
    logo = team.get("logo")
    if isinstance(logo, str) and logo.strip():
        return logo.strip()
    return None


def collect_candidates(events: list, d1_ids: set[str]) -> tuple[list[dict], Counter, dict[str, dict]]:
    """Pull completed non-neutral Division I home games and exclusion counts.

    Off-arena games are still in the candidate list. ``assign_arenas`` drops
    them after every game for the team has been seen.
    """
    counts: Counter = Counter()
    candidates: list[dict] = []
    profiles: dict[str, dict] = {}
    seen_ids: dict[str, dict] = {}
    if not isinstance(events, list):
        return [], counts, profiles
    for event in events:
        if not isinstance(event, dict):
            counts["skipped"] += 1
            continue
        _remember_profiles(event, profiles)
        if not event_completed(event):
            counts["not_completed"] += 1
            continue
        competition = _competition(event)
        if competition is None:
            counts["skipped"] += 1
            continue
        if competition.get("neutralSite") is True:
            counts["neutral_site"] += 1
            continue
        home, away = _sides(competition)
        if home is None or away is None:
            counts["missing_sides"] += 1
            continue
        home_team = home.get("team") or {}
        away_team = away.get("team") or {}
        home_id = _id(home_team.get("id"))
        away_id = _id(away_team.get("id"))
        if not home_id or not away_id:
            counts["missing_sides"] += 1
            continue
        if home_id not in d1_ids or away_id not in d1_ids:
            counts["non_d1"] += 1
            continue
        event_id = _id(event.get("id")) or _id(competition.get("id"))
        if not event_id:
            counts["skipped"] += 1
            continue
        attendance, reason = parse_attendance(competition.get("attendance"))
        venue = competition.get("venue") or {}
        game = {
            "id": event_id,
            "date": event.get("date"),
            "home_id": home_id,
            "away_id": away_id,
            "away_school": str(away_team.get("location") or away_team.get("shortDisplayName") or "Opponent").strip(),
            "away_mascot": str(away_team.get("name") or "").strip() or None,
            "listed_venue_id": _id((home_team.get("venue") or {}).get("id")),
            "venue_id": _id(venue.get("id")),
            "venue": str(venue.get("fullName") or "").strip() or None,
            "attendance": attendance,
            "unreported_reason": reason,
            "season_type": season_type_of(event),
            "home_score": parse_score(home.get("score")),
            "away_score": parse_score(away.get("score")),
        }
        previous = seen_ids.get(event_id)
        if previous is None or (previous.get("attendance") is None and attendance is not None):
            seen_ids[event_id] = game
    candidates = list(seen_ids.values())
    counts["candidate_home_games"] = len(candidates)
    return candidates, counts, profiles


def _competition(event: dict) -> dict | None:
    competitions = event.get("competitions")
    if not isinstance(competitions, list) or not competitions:
        return None
    competition = competitions[0]
    return competition if isinstance(competition, dict) else None


def _sides(competition: dict) -> tuple[dict | None, dict | None]:
    competitors = competition.get("competitors")
    if not isinstance(competitors, list):
        return None, None
    home = next((row for row in competitors if isinstance(row, dict) and row.get("homeAway") == "home"), None)
    away = next((row for row in competitors if isinstance(row, dict) and row.get("homeAway") == "away"), None)
    return home, away


def _remember_profiles(event: dict, profiles: dict[str, dict]) -> None:
    competition = _competition(event)
    if competition is None:
        return
    for competitor in competition.get("competitors") or []:
        if not isinstance(competitor, dict):
            continue
        team = competitor.get("team") or {}
        team_id = _id(team.get("id"))
        if not team_id:
            continue
        profile = profiles.setdefault(team_id, {})
        color = css_color(team.get("color"))
        alternate = css_color(team.get("alternateColor"))
        if color:
            profile["color"] = color
        if alternate:
            profile["alternate_color"] = alternate
        logo = team.get("logo")
        if isinstance(logo, str) and logo.strip():
            profile["logo"] = logo.strip()
        venue_id = _id((team.get("venue") or {}).get("id"))
        if venue_id:
            profile["venue_id"] = venue_id


def arena_for(games: list[dict]) -> str | None:
    """The building ESPN lists as this team's home arena.

    A downtown or football building can host more "home" games than the
    arena on the team record (Madison Square Garden, PeoplesBank Arena).
    Those still do not count. The listed venue is the arena when the team
    played at least one Division I home game there. If that id never appears,
    the building used most often is the fallback.
    """
    counts = Counter(game.get("venue_id") for game in games if game.get("venue_id"))
    if not counts:
        return None
    listed_ids = [game.get("listed_venue_id") for game in games if game.get("listed_venue_id")]
    listed = Counter(listed_ids).most_common(1)[0][0] if listed_ids else None
    if listed and counts.get(listed, 0) > 0:
        return listed
    return counts.most_common(1)[0][0]


def assign_arenas(candidates: list[dict]) -> tuple[list[dict], list[dict]]:
    """Keep games at the home arena. Return ``(kept, off_arena)``."""
    by_home: dict[str, list[dict]] = defaultdict(list)
    for game in candidates:
        by_home[game["home_id"]].append(game)
    kept: list[dict] = []
    off_arena: list[dict] = []
    for games in by_home.values():
        arena = arena_for(games)
        for game in games:
            venue_id = game.get("venue_id")
            if arena is None or venue_id == arena:
                kept.append(game)
            else:
                off_arena.append(game)
    return kept, off_arena


def build_cache(
    *,
    season: int,
    standings: dict,
    events_by_day: list[list],
    fetched_at: str,
    today: date | None = None,
) -> dict:
    """Turn ESPN payloads into the committed season cache. No invented crowds."""
    conferences, teams, d1_ids, espn_label = parse_standings(standings)
    unique_events = _unique_events(events_by_day)
    candidates, counts, profiles = collect_candidates(unique_events, d1_ids)
    kept, off_arena = assign_arenas(candidates)
    counts["off_arena"] = len(off_arena)
    counts["home_games"] = len(kept)
    reported = sum(1 for game in kept if game.get("attendance") is not None)
    zeros = sum(1 for game in kept if game.get("unreported_reason") == "zero")
    missing = sum(1 for game in kept if game.get("unreported_reason") == "missing")
    by_team_off: dict[str, list[dict]] = defaultdict(list)
    for game in off_arena:
        by_team_off[game["home_id"]].append(
            {
                "date": game.get("date"),
                "opponent": game.get("away_school"),
                "venue": game.get("venue"),
            }
        )
    teams_by_id = {team["id"]: team for team in teams}
    for team in teams:
        profile = profiles.get(team["id"]) or {}
        if profile.get("color"):
            team["color"] = profile["color"]
        if profile.get("alternate_color"):
            team["alternate_color"] = profile["alternate_color"]
        if profile.get("logo") and not team.get("logo"):
            team["logo"] = profile["logo"]
        if profile.get("venue_id"):
            team["venue_id"] = profile["venue_id"]
        extras = by_team_off.get(team["id"]) or []
        extras.sort(key=lambda row: row.get("date") or "")
        team["off_arena_games"] = extras
    # A Division I id that was not in standings cannot be a home team here,
    # because candidates were filtered to standings ids.
    _assign_slugs(teams)
    games = []
    for game in kept:
        if game["home_id"] not in teams_by_id:
            continue
        games.append(_public_game(game))
    games.sort(key=lambda game: (game.get("date") or "", game["id"]))
    teams.sort(key=lambda team: (conference_sort_index(team["conference"]), team["school"].casefold(), team["id"]))
    day = today or date.today()
    in_progress = season == current_basketball_season(day) and day < date(season, 4, 20)
    through = None
    for game in games:
        if game.get("date") and (through is None or game["date"] > through):
            through = game["date"]
    return {
        "sport": "mens-college-basketball",
        "season": season,
        "label": season_label(season, espn_label),
        "source": "espn",
        "attendance_source": "espn_scoreboard",
        "fetched_at": fetched_at,
        "in_progress": in_progress,
        "through_date": through,
        "attendance_note": ATTENDANCE_NOTE,
        "conferences": conferences,
        "teams": teams,
        "games": games,
        "exclusions": {
            "neutral_site": counts["neutral_site"],
            "non_d1": counts["non_d1"],
            "not_completed": counts["not_completed"],
            "off_arena": counts["off_arena"],
            "missing_sides": counts["missing_sides"],
        },
        "attendance": {
            "home_games": len(games),
            "reported": reported,
            "not_reported": zeros + missing,
            "zero": zeros,
            "missing": missing,
        },
    }


def _assign_slugs(teams: list[dict]) -> None:
    ordered = sorted(teams, key=lambda team: (slugify(team["school"]), team["id"]))
    used: set[str] = set()
    for team in ordered:
        base = slugify(team["school"])
        slug = base
        if slug in used:
            slug = f"{base}-{team['id']}"
        used.add(slug)
        team["slug"] = slug


def _public_game(game: dict) -> dict:
    attendance = game.get("attendance")
    if not isinstance(attendance, int) or attendance <= 0:
        attendance = None
    home_score = game.get("home_score")
    away_score = game.get("away_score")
    result = None
    if home_score is not None and away_score is not None:
        if home_score > away_score:
            result = "W"
        elif home_score < away_score:
            result = "L"
        else:
            result = "T"
    return {
        "id": game["id"],
        "date": game.get("date"),
        "home_id": game["home_id"],
        "away_id": game["away_id"],
        "away_school": game.get("away_school"),
        "away_mascot": game.get("away_mascot"),
        "venue": game.get("venue"),
        "attendance": attendance,
        "unreported_reason": None if attendance is not None else (game.get("unreported_reason") or "missing"),
        "season_type": game.get("season_type") or "regular",
        "home_score": home_score,
        "away_score": away_score,
        "result": result,
    }


def coverage_by_conference(cache: dict) -> list[dict]:
    """Per-conference counts, for the refresh log and sanity checks."""
    teams = {team["id"]: team for team in cache.get("teams") or []}
    buckets: dict[str, list[dict]] = defaultdict(list)
    for game in cache.get("games") or []:
        team = teams.get(game.get("home_id"))
        name = team["conference"] if team else "Unknown"
        buckets[name].append(game)
    rows = []
    for conference, games in buckets.items():
        reported = [game["attendance"] for game in games if isinstance(game.get("attendance"), int) and game["attendance"] > 0]
        zeros = sum(1 for game in games if game.get("unreported_reason") == "zero")
        missing = sum(1 for game in games if game.get("attendance") is None and game.get("unreported_reason") != "zero")
        rows.append(
            {
                "conference": conference,
                "tier": tier_for(conference),
                "home_games": len(games),
                "reported": len(reported),
                "zero": zeros,
                "missing": missing,
                "avg_attendance": round(sum(reported) / len(reported)) if reported else None,
            }
        )
    rows.sort(key=lambda row: conference_sort_index(row["conference"]))
    return rows


def record_label(wins: int | None, losses: int | None) -> str | None:
    if wins is None or losses is None:
        return None
    return f"{wins}-{losses}"


def _counted_venue(games: list[dict]) -> str | None:
    names = [game.get("venue") for game in games if game.get("venue")]
    if not names:
        return None
    return Counter(names).most_common(1)[0][0]


def _arena_for_team(team: dict, games: list[dict], season: int | None) -> dict | None:
    return resolve_arena(team.get("id"), season, _counted_venue(games))


def _school_summary(team: dict, games: list[dict], season: int | None = None) -> dict:
    ordered = sorted(games, key=lambda game: (game.get("date") or "", game.get("id") or ""))
    reported = [game["attendance"] for game in ordered if isinstance(game.get("attendance"), int) and game["attendance"] > 0]
    unreported = [game for game in ordered if game.get("attendance") is None]
    arena = _arena_for_team(team, ordered, season)
    capacity = arena.get("capacity") if arena else None
    if not isinstance(capacity, int) or capacity <= 0:
        capacity = None
    fill = [capacity_percent(crowd, capacity) for crowd in reported]
    fill = [value for value in fill if value is not None]
    last = ordered[-1] if ordered else None
    last_status = "awaiting"
    last_attendance = None
    if last is not None:
        if isinstance(last.get("attendance"), int) and last["attendance"] > 0:
            last_status = "reported"
            last_attendance = last["attendance"]
        else:
            last_status = "not_reported"
    wins = team.get("wins")
    losses = team.get("losses")
    decided = None
    win_pct = None
    if isinstance(wins, int) and isinstance(losses, int):
        decided = wins + losses
        if decided:
            win_pct = wins / decided
    conference = team.get("conference") or "Independent"
    return {
        "id": team["id"],
        "slug": team["slug"],
        "school": team["school"],
        "mascot": team.get("mascot"),
        "abbreviation": team.get("abbreviation"),
        "conference": conference,
        "tier": tier_for(conference),
        "color": team.get("color") or "#1e3a5f",
        "alternate_color": team.get("alternate_color"),
        "logo": team.get("logo"),
        "wins": wins,
        "losses": losses,
        "win_pct": win_pct,
        "record": record_label(wins, losses),
        "record_source": "espn_standings" if wins is not None and losses is not None else None,
        "reported_home_games": len(reported),
        "unreported_home_games": len(unreported),
        "home_games_count": len(ordered),
        "avg_home_attendance": (sum(reported) / len(reported)) if reported else None,
        "last_home_attendance": last_attendance,
        "last_home_attendance_status": last_status,
        "last_home_opponent": last.get("away_school") if last else None,
        "last_home_date": last.get("date") if last else None,
        "off_arena_count": len(team.get("off_arena_games") or []),
        "arena": arena.get("arena") if arena else None,
        "city": arena.get("city") if arena else None,
        "state": arena.get("state") if arena else None,
        "capacity": capacity,
        "arena_source": arena.get("source") if arena else None,
        "avg_capacity_pct": (sum(fill) / len(fill)) if fill else None,
    }


def _unique_events(events_by_day: list[list]) -> list:
    """One copy of each ESPN event. A later copy wins when it has a crowd and the first does not."""
    chosen: dict[str, dict] = {}
    order: list[str] = []
    anonymous: list[dict] = []
    for events in events_by_day:
        if not isinstance(events, list):
            continue
        for event in events:
            if not isinstance(event, dict):
                continue
            event_id = _id(event.get("id"))
            if not event_id:
                anonymous.append(event)
                continue
            previous = chosen.get(event_id)
            if previous is None:
                chosen[event_id] = event
                order.append(event_id)
                continue
            if _event_attendance(previous) is None and _event_attendance(event) is not None:
                chosen[event_id] = event
    return [chosen[event_id] for event_id in order] + anonymous


def _event_attendance(event: dict):
    competition = _competition(event)
    if competition is None:
        return None
    attendance, _reason = parse_attendance(competition.get("attendance"))
    return attendance


def _sections(schools: list[dict], sort: str) -> list[dict]:
    grouped: dict[str, list[dict]] = defaultdict(list)
    for school in schools:
        grouped[school["conference"]].append(school)
    sections = []
    for conference, members in grouped.items():
        members = _sort_members(members, sort)
        sections.append(
            {
                "tier": tier_for(conference),
                "conference": conference,
                "slugs": [school["slug"] for school in members],
                "school_count": len(members),
            }
        )
    sections.sort(key=lambda section: conference_sort_index(section["conference"]))
    return sections


def _sort_members(members: list[dict], sort: str) -> list[dict]:
    if sort == "record":
        return sorted(
            members,
            key=lambda school: (
                school.get("win_pct") is None,
                -(school.get("win_pct") or 0),
                school["school"].casefold(),
            ),
        )
    if sort == "name":
        return sorted(members, key=lambda school: school["school"].casefold())
    return sorted(
        members,
        key=lambda school: (
            school.get("avg_home_attendance") is None,
            -(school.get("avg_home_attendance") or 0),
            school["school"].casefold(),
        ),
    )


def pooled_conference_averages(cache: dict) -> dict[str, dict]:
    teams = {team["id"]: team for team in cache.get("teams") or []}
    buckets: dict[str, list[int]] = defaultdict(list)
    unreported: Counter = Counter()
    for game in cache.get("games") or []:
        team = teams.get(game.get("home_id"))
        if team is None:
            continue
        name = team["conference"]
        attendance = game.get("attendance")
        if isinstance(attendance, int) and attendance > 0:
            buckets[name].append(attendance)
        else:
            unreported[name] += 1
    summary = {}
    for name, crowds in buckets.items():
        summary[name] = {
            "avg_home_attendance": sum(crowds) / len(crowds),
            "reported_games": len(crowds),
            "unreported_games": unreported[name],
        }
    for name, count in unreported.items():
        summary.setdefault(
            name,
            {"avg_home_attendance": None, "reported_games": 0, "unreported_games": count},
        )
    return summary


def assemble_season(cache: dict) -> dict:
    """Season list: one row per Division I team, no per-game arrays."""
    games_by_home: dict[str, list[dict]] = defaultdict(list)
    for game in cache.get("games") or []:
        games_by_home[game["home_id"]].append(game)
    season = cache.get("season")
    schools = [
        _school_summary(team, games_by_home.get(team["id"], []), season)
        for team in cache.get("teams") or []
    ]
    averages = pooled_conference_averages(cache)
    orders = {}
    for sort in ("attendance", "record", "name"):
        sections = _sections(schools, sort)
        for section in sections:
            extra = averages.get(section["conference"]) or {}
            section["avg_home_attendance"] = extra.get("avg_home_attendance")
            section["reported_games"] = extra.get("reported_games") or 0
            section["unreported_games"] = extra.get("unreported_games") or 0
        orders[sort] = sections
    attendance = cache.get("attendance") or {}
    return {
        "meta": _meta(cache, len(schools)),
        "orders": orders,
        "schools": schools,
        "attendance": {
            "home_games": attendance.get("home_games") or 0,
            "reported": attendance.get("reported") or 0,
            "not_reported": attendance.get("not_reported") or 0,
            "zero": attendance.get("zero") or 0,
            "missing": attendance.get("missing") or 0,
        },
    }


def assemble_school(cache: dict, slug: str) -> dict | None:
    team = next((row for row in cache.get("teams") or [] if row.get("slug") == slug), None)
    if team is None:
        return None
    games = [game for game in cache.get("games") or [] if game.get("home_id") == team["id"]]
    summary = _school_summary(team, games, cache.get("season"))
    summary["home_games"] = [
        _school_game(game, summary.get("capacity"), summary.get("arena_source"))
        for game in sorted(games, key=lambda row: (row.get("date") or "", row.get("id") or ""))
    ]
    summary["off_arena_games"] = list(team.get("off_arena_games") or [])
    return {
        "meta": _meta(cache, None),
        "school": summary,
    }


def _school_game(game: dict, capacity: int | None = None, capacity_source_url: str | None = None) -> dict:
    attendance = game.get("attendance")
    if not isinstance(attendance, int) or attendance <= 0:
        attendance = None
    opponent = game.get("away_school") or "Opponent"
    when = game.get("date") or ""
    status = "reported" if attendance is not None else "not_reported"
    payload = {
        "id": game.get("id"),
        "date": game.get("date"),
        "opponent": opponent,
        "opponent_mascot": game.get("away_mascot"),
        "venue": game.get("venue"),
        "attendance": attendance,
        "attendance_status": status,
        "unreported_reason": None if attendance is not None else (game.get("unreported_reason") or "missing"),
        "season_type": game.get("season_type") or "regular",
        "home_points": game.get("home_score"),
        "away_points": game.get("away_score"),
        "result": game.get("result"),
        "label": opponent,
        "start_date": when,
    }
    if isinstance(capacity, int) and capacity > 0:
        payload["capacity"] = capacity
        payload["capacity_pct"] = capacity_percent(attendance, capacity)
        payload["capacity_source"] = "home_arena"
        payload["capacity_source_url"] = capacity_source_url
    return payload


def _meta(cache: dict, team_count: int | None) -> dict:
    attendance = cache.get("attendance") or {}
    return {
        "sport": "mens-college-basketball",
        "source": "espn",
        "season": cache.get("season"),
        "label": cache.get("label"),
        "fetched_at": cache.get("fetched_at"),
        "in_progress": bool(cache.get("in_progress")),
        "through_date": cache.get("through_date"),
        "attendance_note": cache.get("attendance_note") or ATTENDANCE_NOTE,
        "team_count": team_count if team_count is not None else len(cache.get("teams") or []),
        "home_games": attendance.get("home_games") or 0,
        "reported_games": attendance.get("reported") or 0,
        "unreported_games": attendance.get("not_reported") or 0,
        "logo_note": (
            "Logos are the URLs ESPN publishes on each team. "
            "Showing them here does not grant rights to the marks."
        ),
    }


def list_seasons(today: date | None = None) -> dict:
    from attendee_tracker.store import read_json

    current = current_basketball_season(today)
    seasons = []
    for path in sorted(basketball_dir().glob("*.json")):
        if not path.stem.isdigit():
            continue
        payload = read_json(path)
        if not isinstance(payload, dict) or payload.get("sport") != "mens-college-basketball":
            continue
        attendance = payload.get("attendance") or {}
        seasons.append(
            {
                "season": payload.get("season"),
                "label": payload.get("label"),
                "in_progress": bool(payload.get("in_progress")),
                "fetched_at": payload.get("fetched_at"),
                "through_date": payload.get("through_date"),
                "team_count": len(payload.get("teams") or []),
                "home_games": attendance.get("home_games") or 0,
                "reported": attendance.get("reported") or 0,
                "not_reported": attendance.get("not_reported") or 0,
            }
        )
    seasons.sort(key=lambda row: row.get("season") or 0, reverse=True)
    return {
        "sport": "mens-college-basketball",
        "source": "espn",
        "current_season": current,
        "attendance_note": ATTENDANCE_NOTE,
        "seasons": seasons,
    }


def load_cache(season: int) -> dict | None:
    from attendee_tracker.store import read_json

    payload = read_json(basketball_path(season))
    if payload is None:
        return None
    if not isinstance(payload, dict):
        raise ValueError(f"Basketball cache {basketball_path(season)} is not a JSON object.")
    return payload
