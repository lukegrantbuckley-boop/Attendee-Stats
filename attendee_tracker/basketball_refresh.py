"""Refresh men's Division I basketball attendance from ESPN.

The scoreboard is the source. One request per day, ``groups=50`` for every
Division I game. Completed non-neutral home games against another Division I
team are kept when they were played at the home team's own arena. A reported
attendance of 0 stays unreported. Nothing is invented.

Usage:
    python -m attendee_tracker.basketball_refresh
    python -m attendee_tracker.basketball_refresh --season 2027
    python -m attendee_tracker.basketball_refresh --season 2026 --season 2027 --force
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone

from attendee_tracker.basketball import (
    basketball_path,
    build_cache,
    coverage_by_conference,
    current_basketball_season,
    season_dates,
)
from attendee_tracker.config import DEFAULT_MIN_INTERVAL_HOURS, load_dotenv
from attendee_tracker.store import read_json, write_json

SCOREBOARD = (
    "https://site.api.espn.com/apis/site/v2/sports/basketball/"
    "mens-college-basketball/scoreboard?groups=50&dates={ymd}&limit=500"
)
STANDINGS = (
    "https://site.api.espn.com/apis/v2/sports/basketball/"
    "mens-college-basketball/standings?season={season}"
)
USER_AGENT = "AttendeeTracker/1.0 (mens basketball attendance refresh)"
SCOREBOARD_CAP = 500


class BasketballRefreshError(RuntimeError):
    """ESPN could not be read. The previous cache is left in place."""


def main(argv: list[str] | None = None) -> None:
    load_dotenv()
    parser = argparse.ArgumentParser(
        description="Pull men's Division I basketball home attendance from the ESPN scoreboard."
    )
    parser.add_argument(
        "--season",
        dest="seasons",
        action="append",
        type=int,
        default=None,
        help="ESPN season year (the year the season ends). Repeat to refresh more than one. Defaults to the current season.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-pull ESPN even if this season's cache is inside the freshness window.",
    )
    parser.add_argument(
        "--min-interval-hours",
        type=float,
        default=DEFAULT_MIN_INTERVAL_HOURS,
        help="Skip a season fetched more recently than this. Default: 18.",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=6,
        help="How many scoreboard days to request at once. Default: 6.",
    )
    args = parser.parse_args(argv)
    seasons = args.seasons or [current_basketball_season()]
    failures = 0
    for season in seasons:
        try:
            summary = refresh_basketball_season(
                season=season,
                force=args.force,
                min_interval_hours=args.min_interval_hours,
                workers=max(1, args.workers),
            )
        except BasketballRefreshError as exc:
            failures += 1
            print(str(exc), file=sys.stderr)
            print(
                f"{season}: the previous cache, if any, was left in place. No attendance was invented.",
                file=sys.stderr,
            )
            continue
        _print_summary(summary)
    if failures:
        raise SystemExit(1)


def refresh_basketball_season(
    *,
    season: int,
    force: bool = False,
    min_interval_hours: float = DEFAULT_MIN_INTERVAL_HOURS,
    get_json=None,
    today: date | None = None,
    workers: int = 6,
    dates: list[date] | None = None,
) -> dict:
    """Fetch one season and write ``data/basketball/{season}.json``.

    ``get_json`` and ``dates`` are for tests. A failed fetch does not write.
    """
    day = today or date.today()
    path = basketball_path(season)
    existing = read_json(path)
    if not force and _is_fresh(existing, min_interval_hours):
        attendance = (existing or {}).get("attendance") or {}
        return {
            "season": season,
            "label": (existing or {}).get("label"),
            "skipped": True,
            "path": str(path),
            "home_games": attendance.get("home_games") or 0,
            "reported": attendance.get("reported") or 0,
            "not_reported": attendance.get("not_reported") or 0,
            "coverage": coverage_by_conference(existing or {}),
        }
    fetch = get_json or http_get_json
    days = list(dates) if dates is not None else season_dates(season, day)
    standings = fetch(STANDINGS.format(season=season))
    if not isinstance(standings, dict):
        raise BasketballRefreshError(f"ESPN standings for {season} were not a JSON object.")
    events_by_day = _fetch_days(days, fetch, workers)
    cache = build_cache(
        season=season,
        standings=standings,
        events_by_day=events_by_day,
        fetched_at=_iso(),
        today=day,
    )
    write_json(path, cache)
    attendance = cache["attendance"]
    return {
        "season": season,
        "label": cache["label"],
        "skipped": False,
        "path": str(path),
        "home_games": attendance["home_games"],
        "reported": attendance["reported"],
        "not_reported": attendance["not_reported"],
        "zero": attendance["zero"],
        "missing": attendance["missing"],
        "exclusions": cache["exclusions"],
        "through_date": cache.get("through_date"),
        "in_progress": cache.get("in_progress"),
        "team_count": len(cache["teams"]),
        "coverage": coverage_by_conference(cache),
    }


def http_get_json(url: str) -> dict:
    last_error: Exception | None = None
    for attempt in range(4):
        try:
            request = urllib.request.Request(
                url,
                headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
            )
            with urllib.request.urlopen(request, timeout=45) as response:
                payload = json.loads(response.read().decode("utf-8"))
            if not isinstance(payload, dict):
                raise BasketballRefreshError(f"ESPN returned a non-object for {url}")
            _reject_truncated_scoreboard(url, payload)
            return payload
        except BasketballRefreshError:
            raise
        except urllib.error.HTTPError as exc:
            last_error = exc
            if exc.code not in {429, 500, 502, 503, 504}:
                raise BasketballRefreshError(f"ESPN returned HTTP {exc.code} for {url}") from exc
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError) as exc:
            last_error = exc
        time.sleep(0.4 * (2**attempt))
    raise BasketballRefreshError(f"ESPN could not be read ({url}): {last_error}")


def _reject_truncated_scoreboard(url: str, payload: dict) -> None:
    if "scoreboard" not in url:
        return
    events = payload.get("events")
    if isinstance(events, list) and len(events) >= SCOREBOARD_CAP:
        raise BasketballRefreshError(
            f"ESPN returned {len(events)} events for {url}, which is the request cap. "
            "The day was not saved, so games were not dropped silently."
        )


def _fetch_days(days: list[date], fetch, workers: int) -> list[list]:
    if not days:
        return []
    urls = [(day, SCOREBOARD.format(ymd=day.strftime("%Y%m%d"))) for day in days]
    if workers <= 1 or len(urls) == 1:
        payloads = []
        for index, (day, url) in enumerate(urls, start=1):
            payloads.append(_events_of(fetch(url), day))
            if index % 25 == 0:
                print(f"  scoreboard {index}/{len(urls)} ({day.isoformat()})", flush=True)
        return payloads
    ordered: list[list | None] = [None] * len(urls)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(fetch, url): index for index, (_day, url) in enumerate(urls)}
        done = 0
        try:
            for future in as_completed(futures):
                index = futures[future]
                ordered[index] = _events_of(future.result(), urls[index][0])
                done += 1
                if done % 25 == 0:
                    print(f"  scoreboard {done}/{len(urls)}", flush=True)
        except Exception:
            pool.shutdown(wait=False, cancel_futures=True)
            raise
    return [events or [] for events in ordered]


def _events_of(payload: dict, day: date) -> list:
    if not isinstance(payload, dict):
        raise BasketballRefreshError(f"ESPN scoreboard for {day.isoformat()} was not a JSON object.")
    events = payload.get("events")
    if events is None:
        return []
    if not isinstance(events, list):
        raise BasketballRefreshError(f"ESPN scoreboard for {day.isoformat()} had no events list.")
    return events


def _is_fresh(payload, min_interval_hours: float) -> bool:
    if not isinstance(payload, dict) or payload.get("sport") != "mens-college-basketball":
        return False
    fetched = payload.get("fetched_at")
    if not isinstance(fetched, str):
        return False
    try:
        moment = datetime.fromisoformat(fetched.replace("Z", "+00:00"))
    except ValueError:
        return False
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    age = datetime.now(timezone.utc) - moment.astimezone(timezone.utc)
    return age < timedelta(hours=min_interval_hours)


def _iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _print_summary(summary: dict) -> None:
    label = summary.get("label") or summary.get("season")
    if summary.get("skipped"):
        print(
            f"{label}: cache is fresh, left in place "
            f"({summary.get('home_games')} home games, {summary.get('reported')} reported)."
        )
        return
    exclusions = summary.get("exclusions") or {}
    print(
        f"{label}: {summary.get('team_count')} teams, "
        f"{summary.get('home_games')} own-arena home games, "
        f"{summary.get('reported')} with attendance, "
        f"{summary.get('not_reported')} not reported "
        f"({summary.get('zero')} zero, {summary.get('missing')} missing)."
    )
    print(
        "  excluded "
        f"neutral {exclusions.get('neutral_site', 0)}, "
        f"non-D1 {exclusions.get('non_d1', 0)}, "
        f"off-arena {exclusions.get('off_arena', 0)}, "
        f"not completed {exclusions.get('not_completed', 0)}."
    )
    if summary.get("through_date"):
        print(f"  latest counted game: {summary['through_date']}")
    print(f"  wrote {summary.get('path')}")


if __name__ == "__main__":
    main()
