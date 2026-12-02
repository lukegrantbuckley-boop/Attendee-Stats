"""Men's basketball attendance: ESPN filters, cache, and API.

The committed-cache checks lock the snapshot in ``data/basketball/``.
Update them when a refresh legitimately changes the totals.


These tests never call ESPN. The refresh path is exercised with a fake getter.
"""

import json
from datetime import date
from pathlib import Path

from fastapi.testclient import TestClient

from attendee_tracker.app import app
from attendee_tracker.basketball import (
    TIER_FEATURED,
    TIER_MID,
    TIER_POWER,
    arena_for,
    assemble_school,
    assemble_season,
    assign_arenas,
    build_cache,
    parse_attendance,
    tier_for,
)
from attendee_tracker.basketball_refresh import refresh_basketball_season


def test_parse_attendance_treats_zero_as_unreported_and_keeps_a_real_crowd():
    assert parse_attendance(9314) == (9314, None)
    assert parse_attendance("10,049") == (10049, None)
    assert parse_attendance(4000.0) == (4000, None)
    assert parse_attendance(0) == (None, "zero")
    assert parse_attendance(0.0) == (None, "zero")
    assert parse_attendance(None) == (None, "missing")
    assert parse_attendance(True) == (None, "missing")
    assert parse_attendance(False) == (None, "missing")
    assert parse_attendance(-5) == (None, "missing")
    assert parse_attendance("n/a") == (None, "missing")
    assert parse_attendance(12.5) == (None, "missing")


def test_tiers_follow_espn_names_including_realignment_labels():
    assert tier_for("Atlantic Coast Conference") == TIER_POWER
    assert tier_for("Big Ten Conference") == TIER_POWER
    assert tier_for("Big 12 Conference") == TIER_POWER
    assert tier_for("Southeastern Conference") == TIER_POWER
    assert tier_for("Big East Conference") == TIER_FEATURED
    assert tier_for("Atlantic 10 Conference") == TIER_FEATURED
    assert tier_for("Pac-12 Conference") == TIER_MID
    assert tier_for("Metro Conference") == TIER_MID
    assert tier_for("West Coast Conference") == TIER_MID


def test_arena_is_the_listed_building_even_when_another_venue_hosts_more_games():
    listed_home = [_game(venue="A", listed="A") for _ in range(5)]
    listed_home += [_game(venue="B", listed="A") for _ in range(12)]
    assert arena_for(listed_home) == "A"

    tied = [_game(venue="A", listed="A") for _ in range(3)] + [_game(venue="B", listed="A") for _ in range(3)]
    assert arena_for(tied) == "A"


def test_arena_falls_back_when_the_listed_id_never_hosts_a_game():
    nowhere_listed = [_game(venue="C", listed="A") for _ in range(4)]
    assert arena_for(nowhere_listed) == "C"


def test_build_cache_drops_neutral_non_d1_and_off_arena_and_does_not_average_zero():
    cache = build_cache(
        season=2027,
        standings=_standings(),
        events_by_day=[[
            _event("1", home="10", away="11", attendance=8000, venue="100", listed="100"),
            _event("2", home="10", away="11", attendance=0, venue="100", listed="100"),
            _event("3", home="10", away="11", attendance=None, venue="100", listed="100"),
            _event("4", home="10", away="11", attendance=15000, venue="999", listed="100", neutral=True),
            _event("5", home="10", away="99", attendance=79, venue="100", listed="100"),
            _event("6", home="10", away="11", attendance=12000, venue="500", listed="100"),
            _event("7", home="12", away="11", attendance=9000, venue="200", listed="200", season_type=3),
            _event("8", home="10", away="11", attendance=7000, venue="100", listed="100", completed=False),
        ]],
        fetched_at="2026-12-02T12:00:00Z",
        today=date(2026, 12, 2),
    )
    games = {game["id"]: game for game in cache["games"]}
    assert set(games) == {"1", "2", "3", "7"}
    assert games["1"]["attendance"] == 8000
    assert games["2"]["attendance"] is None
    assert games["2"]["unreported_reason"] == "zero"
    assert games["3"]["unreported_reason"] == "missing"
    assert games["7"]["season_type"] == "postseason"
    assert cache["exclusions"]["neutral_site"] == 1
    assert cache["exclusions"]["non_d1"] == 1
    assert cache["exclusions"]["off_arena"] == 1
    assert cache["exclusions"]["not_completed"] == 1
    assert cache["attendance"]["reported"] == 2
    assert cache["attendance"]["zero"] == 1
    assert cache["attendance"]["missing"] == 1
    assert '"attendance": 0' not in json.dumps(cache)

    duke = next(team for team in cache["teams"] if team["id"] == "10")
    assert duke["conference"] == "Atlantic Coast Conference"
    assert len(duke["off_arena_games"]) == 1
    assert "attendance" not in duke["off_arena_games"][0]

    season = assemble_season(cache)
    school = next(row for row in season["schools"] if row["slug"] == "duke")
    assert school["tier"] == TIER_POWER
    assert school["avg_home_attendance"] == 8000
    assert school["reported_home_games"] == 1
    assert school["unreported_home_games"] == 2
    assert school["record"] == "9-1"
    big_east = next(row for row in season["schools"] if row["school"] == "Villanova")
    assert big_east["tier"] == TIER_FEATURED
    assert big_east["avg_home_attendance"] == 9000

    detail = assemble_school(cache, "duke")
    assert [game["attendance"] for game in detail["school"]["home_games"]] == [8000, None, None]
    assert '"attendance": 0' not in json.dumps(detail)
    conference = next(row for row in season["orders"]["attendance"] if row["conference"] == "Atlantic Coast Conference")
    assert conference["avg_home_attendance"] == 8000
    assert conference["slugs"][0] == "duke"


def test_assign_arenas_keeps_only_the_home_building():
    games = [
        _game(home="10", venue="100", listed="100", attendance=5000),
        _game(home="10", venue="500", listed="100", attendance=14000),
    ]
    kept, dropped = assign_arenas(games)
    assert [game["venue_id"] for game in kept] == ["100"]
    assert [game["venue_id"] for game in dropped] == ["500"]


def test_refresh_writes_a_cache_and_skips_a_fresh_one(monkeypatch, tmp_path):
    monkeypatch.setenv("ATTENDEE_DATA_DIR", str(tmp_path))
    calls = {"n": 0}

    def get_json(url):
        calls["n"] += 1
        if "standings" in url:
            return _standings()
        return {"events": [
            _event("1", home="10", away="11", attendance=8000, venue="100", listed="100"),
            _event("2", home="10", away="11", attendance=0, venue="100", listed="100"),
        ]}

    summary = refresh_basketball_season(
        season=2027,
        force=True,
        get_json=get_json,
        today=date(2026, 12, 2),
        workers=1,
        dates=[date(2026, 11, 10)],
    )
    assert summary["skipped"] is False
    assert summary["reported"] == 1
    assert summary["zero"] == 1
    assert calls["n"] == 2
    written = json.loads((tmp_path / "basketball" / "2027.json").read_text(encoding="utf-8"))
    assert written["source"] == "espn"
    assert written["games"][0]["attendance"] == 8000
    assert '"attendance": 0' not in json.dumps(written)

    again = refresh_basketball_season(
        season=2027,
        force=False,
        get_json=get_json,
        today=date(2026, 12, 2),
        workers=1,
        dates=[date(2026, 11, 10)],
        min_interval_hours=18,
    )
    assert again["skipped"] is True
    assert calls["n"] == 2


def test_basketball_api_serves_the_cache_and_leaves_football_alone(monkeypatch, tmp_path):
    monkeypatch.setenv("ATTENDEE_DATA_DIR", str(tmp_path))
    cache = build_cache(
        season=2027,
        standings=_standings(),
        events_by_day=[[_event("1", home="10", away="11", attendance=8000, venue="100", listed="100")]],
        fetched_at="2026-12-02T12:00:00Z",
        today=date(2026, 12, 2),
    )
    destination = tmp_path / "basketball"
    destination.mkdir()
    (destination / "2027.json").write_text(json.dumps(cache), encoding="utf-8")

    client = TestClient(app)
    missing = client.get("/api/basketball/season?year=2026")
    assert missing.status_code == 404
    assert "not fabricated" in missing.json()["message"]

    index = client.get("/api/basketball")
    assert index.status_code == 200
    assert index.json()["seasons"][0]["season"] == 2027
    assert index.json()["current_season"] == 2027

    season = client.get("/api/basketball/season?year=2027")
    assert season.status_code == 200
    body = season.json()
    assert body["meta"]["source"] == "espn"
    assert body["meta"]["label"] == "2026-27"
    assert body["schools"]
    assert "nil" not in json.dumps(body).casefold()
    assert "valuation" not in json.dumps(body).casefold()
    assert '"attendance": 0' not in season.text

    school = client.get("/api/basketball/school/duke?year=2027")
    assert school.status_code == 200
    assert school.json()["school"]["avg_home_attendance"] == 8000
    assert school.json()["school"]["home_games"][0]["attendance_status"] == "reported"
    assert "capacity" not in school.json()["school"]["home_games"][0]

    unknown = client.get("/api/basketball/school/not-a-school?year=2027")
    assert unknown.status_code == 404

    football = client.get("/api/season")
    assert football.status_code == 200
    assert football.json()["meta"]["source"] == "sample"


def test_committed_caches_match_the_espn_rules():
    """Sanity check against the seasons shipped with the site."""
    root = Path(__file__).resolve().parents[1] / "data" / "basketball"
    last = json.loads((root / "2026.json").read_text(encoding="utf-8"))
    current = json.loads((root / "2027.json").read_text(encoding="utf-8"))
    assert last["label"] == "2025-26"
    assert current["label"] == "2026-27"
    assert current["in_progress"] is True
    assert last["in_progress"] is False
    assert len(last["teams"]) == 365
    assert len(current["teams"]) == 365
    assert last["attendance"] == {
        "home_games": 5006,
        "reported": 4933,
        "not_reported": 73,
        "zero": 73,
        "missing": 0,
    }
    assert current["attendance"] == {
        "home_games": 1078,
        "reported": 1057,
        "not_reported": 21,
        "zero": 21,
        "missing": 0,
    }
    for cache in (last, current):
        for game in cache["games"]:
            attendance = game["attendance"]
            assert attendance is None or (isinstance(attendance, int) and attendance > 0)
            if attendance is None:
                assert game["unreported_reason"] in {"zero", "missing"}
        reported = [game["attendance"] for game in cache["games"] if game["attendance"]]
        assert len(reported) == cache["attendance"]["reported"]
    text = json.dumps({"last": last, "current": current})
    assert '"attendance": 0' not in text

    def conference(cache, name):
        teams = {team["id"]: team for team in cache["teams"]}
        games = [game for game in cache["games"] if teams[game["home_id"]]["conference"] == name]
        return games

    # Power slates line up with the ESPN scoreboard. Mid-majors are lower
    # than a raw home-game count because non-Division I exhibitions are out.
    assert len(conference(current, "Big 12 Conference")) == 74
    assert len(conference(current, "Southeastern Conference")) == 81
    assert len(conference(current, "Big Ten Conference")) == 88
    assert len(conference(current, "Atlantic Coast Conference")) == 99
    assert len(conference(last, "Southeastern Conference")) == 269
    pac = [team for team in current["teams"] if team["conference"] == "Pac-12 Conference"]
    assert pac and all(tier_for(team["conference"]) == TIER_MID for team in pac)
    assert not any(team["conference"] == "Pac-12 Conference" for team in last["teams"])
    metro = [team for team in current["teams"] if team["conference"] == "Metro Conference"]
    assert metro and tier_for(metro[0]["conference"]) == TIER_MID
    johnnies = next(team for team in last["teams"] if team["school"] == "St. John's")
    kept = [game["venue"] for game in last["games"] if game["home_id"] == johnnies["id"]]
    assert kept and set(kept) == {"Carnesecca Arena"}
    assert any(game["venue"] == "Madison Square Garden" for game in johnnies["off_arena_games"])


def _standings():
    return {
        "children": [
            _conference("2", "Atlantic Coast Conference", [
                ("10", "Duke", "Blue Devils", "DUKE", 9, 1),
                ("11", "North Carolina", "Tar Heels", "UNC", 8, 2),
            ]),
            _conference("4", "Big East Conference", [
                ("12", "Villanova", "Wildcats", "NOVA", 7, 3),
            ]),
            _conference("21", "Pac-12 Conference", [
                ("13", "Gonzaga", "Bulldogs", "GONZ", 6, 4),
            ]),
        ]
    }


def _conference(conference_id, name, members):
    return {
        "id": conference_id,
        "name": name,
        "isConference": True,
        "standings": {
            "seasonDisplayName": "2026-27",
            "entries": [
                {
                    "team": {
                        "id": team_id,
                        "location": school,
                        "name": mascot,
                        "abbreviation": abbreviation,
                        "displayName": f"{school} {mascot}",
                        "logos": [{"href": f"https://example.test/{team_id}.png", "rel": ["full", "default"]}],
                    },
                    "stats": [
                        {"type": "wins", "value": wins},
                        {"type": "losses", "value": losses},
                        {"type": "home_wins", "value": 99},
                    ],
                }
                for team_id, school, mascot, abbreviation, wins, losses in members
            ],
        },
    }


def _event(
    event_id,
    *,
    home,
    away,
    attendance,
    venue,
    listed,
    neutral=False,
    completed=True,
    season_type=2,
):
    return {
        "id": event_id,
        "date": f"2026-11-1{event_id}T00:00Z",
        "season": {
            "year": 2027,
            "type": season_type,
            "slug": "post-season" if season_type == 3 else "regular-season",
        },
        "status": {"type": {"completed": completed, "state": "post" if completed else "pre"}},
        "competitions": [
            {
                "id": event_id,
                "attendance": attendance,
                "neutralSite": neutral,
                "venue": {"id": venue, "fullName": f"Venue {venue}"},
                "competitors": [
                    {
                        "homeAway": "home",
                        "score": "80",
                        "team": {
                            "id": home,
                            "location": "Home",
                            "name": "Team",
                            "shortDisplayName": "Home",
                            "color": "003087",
                            "conferenceId": "2",
                            "logo": f"https://example.test/{home}.png",
                            "venue": {"id": listed},
                        },
                    },
                    {
                        "homeAway": "away",
                        "score": "70",
                        "team": {
                            "id": away,
                            "location": "Away",
                            "name": "Visitors",
                            "shortDisplayName": "Away",
                            "conferenceId": "2",
                            "venue": {"id": "1"},
                        },
                    },
                ],
            }
        ],
    }


def _game(*, home="10", venue="100", listed="100", attendance=5000):
    return {
        "id": f"{home}-{venue}-{attendance}",
        "home_id": home,
        "venue_id": venue,
        "listed_venue_id": listed,
        "attendance": attendance,
    }
