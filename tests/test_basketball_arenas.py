"""Basketball arena names and maximum capacities.

Figures come from the checked-in registry. These tests do not hit the network.
"""

import json
from pathlib import Path

from attendee_tracker.basketball import assemble_school, assemble_season, load_cache
from attendee_tracker.basketball_arenas import capacity_percent, resolve_arena


ROOT = Path(__file__).resolve().parents[1] / "data" / "basketball"


def _school(season, name):
    payload = assemble_season(load_cache(season))
    return next(row for row in payload["schools"] if row["school"] == name)


def test_capacity_percent_keeps_a_crowd_over_the_listed_capacity():
    assert capacity_percent(12000, 10000) == 1.2
    assert capacity_percent(None, 10000) is None
    assert capacity_percent(5000, None) is None
    assert capacity_percent(0, 10000) is None


def test_a_different_building_does_not_borrow_capacity():
    cache = load_cache(2026)
    johnnies = next(team for team in cache["teams"] if team["school"] == "St. John's")
    own = resolve_arena(johnnies["id"], 2026, "Carnesecca Arena")
    garden = resolve_arena(johnnies["id"], 2026, "Madison Square Garden")
    assert own["arena"] == "Carnesecca Arena"
    assert own["capacity"] == 6107
    assert garden["capacity"] is None
    assert garden["arena"] == "Madison Square Garden"


def test_season_move_uses_the_building_the_counted_games_were_in():
    previous = _school(2026, "IU Indianapolis")
    current = _school(2027, "IU Indianapolis")
    assert previous["arena"] == "The Jungle"
    assert previous["capacity"] == 1215
    assert current["arena"] == "James T. Morris Arena"
    assert current["capacity"] == 4500
    assert "iuindyjags.com" in previous["arena_source"]
    assert "iuindyjags.com" in current["arena_source"]

    tarleton_previous = _school(2026, "Tarleton State")
    tarleton_current = _school(2027, "Tarleton State")
    assert tarleton_previous["arena"] == "Wisdom Gym"
    assert tarleton_previous["capacity"] == 3000
    assert tarleton_current["arena"] == "EECU Center"
    assert tarleton_current["capacity"] == 8000


def test_counted_home_arena_is_not_the_excluded_building():
    detail = assemble_school(load_cache(2026), "st-john-s")
    school = detail["school"]
    assert school["arena"] == "Carnesecca Arena"
    assert school["capacity"] == 6107
    assert school["city"] == "Queens"
    assert school["state"] == "NY"
    assert school["arena_source"].startswith("https://")
    game = next(row for row in school["home_games"] if row["attendance"])
    assert game["capacity"] == 6107
    assert game["capacity_source"] == "home_arena"
    assert game["capacity_pct"] == game["attendance"] / 6107
    assert game["capacity_source_url"] == school["arena_source"]
    assert all(row["venue"] == "Carnesecca Arena" for row in school["home_games"])

    uconn = _school(2026, "UConn")
    assert uconn["arena"] == "M&T Bank Center at Harry A. Gampel Pavilion"
    assert uconn["capacity"] == 10244
    assert "uconnhuskies.com" in uconn["arena_source"]
    assert uconn["avg_capacity_pct"] > 1


def test_unverified_capacity_stays_blank_and_the_arena_name_remains():
    florida = _school(2027, "Florida")
    assert florida["arena"] == "Tower Hill Arena"
    assert florida["capacity"] is None
    assert florida["avg_capacity_pct"] is None
    assert florida["city"] == "Gainesville"
    assert "floridagators.com" in florida["arena_source"]
    detail = assemble_school(load_cache(2027), florida["slug"])
    assert "capacity" not in detail["school"]["home_games"][0]


def test_registry_covers_every_division_i_team_with_a_source():
    registry = json.loads((ROOT / "arenas.json").read_text(encoding="utf-8"))
    assert registry["list_source"].startswith("https://en.wikipedia.org/wiki/List_of_NCAA_Division_I_basketball_arenas")
    covered = 0
    missing_capacity = []
    over = []
    for year in (2026, 2027):
        cache = load_cache(year)
        season = assemble_season(cache)
        assert len(season["schools"]) == 365
        by_id = {row["id"]: row for row in season["schools"]}
        for school in season["schools"]:
            assert school["arena"]
            assert school["arena_source"] is None or school["arena_source"].startswith("https://")
            if school["capacity"] is None:
                missing_capacity.append((year, school["school"], school["arena"]))
                assert school["avg_capacity_pct"] is None
            else:
                assert isinstance(school["capacity"], int) and school["capacity"] > 0
                assert school["arena_source"].startswith("https://")
                covered += 1
            if school["avg_capacity_pct"] is not None and school["avg_capacity_pct"] > 1:
                over.append((year, school["school"], school["avg_capacity_pct"]))
        detail = assemble_school(cache, by_id[next(iter(by_id))]["slug"])
        assert detail["school"]["arena"]
    # Both seasons, minus Florida twice. IU Indianapolis and Tarleton State
    # have a capacity in each season, so they are inside this count.
    assert covered == 365 * 2 - 2
    assert missing_capacity == [
        (2026, "Florida", "Tower Hill Arena"),
        (2027, "Florida", "Tower Hill Arena"),
    ]
    assert over
    assert all(value > 1 for _year, _school, value in over)


def test_duke_matches_the_wikipedia_list():
    duke = _school(2027, "Duke")
    assert duke["arena"] == "Cameron Indoor Stadium"
    assert duke["capacity"] == 9314
    assert duke["city"] == "Durham"
    assert duke["state"] == "NC"
    assert duke["arena_source"] == "https://en.wikipedia.org/wiki/List_of_NCAA_Division_I_basketball_arenas"
    assert duke["avg_capacity_pct"] is None or duke["avg_capacity_pct"] > 0
