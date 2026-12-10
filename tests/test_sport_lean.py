"""Football fill against the same school's men's basketball fill."""

import json
from collections import defaultdict

import pytest
from fastapi.testclient import TestClient

from attendee_tracker.app import app
from attendee_tracker.basketball import load_cache
from attendee_tracker.sport_lean import (
    BOTH_MIN_FILL,
    FILL_CAP,
    GAP_POINTS,
    LABEL_BASKETBALL,
    LABEL_BOTH,
    LABEL_FOOTBALL,
    LABEL_NEUTRAL,
    MATCH_ID,
    MATCH_NAME,
    MIN_HOME_GAMES,
    REASON_AMBIGUOUS,
    REASON_ID_DISAGREED,
    REASON_NO_BASKETBALL_CAPACITY,
    REASON_NO_TEAM,
    canonical_name,
    classify_fills,
    compare,
    gap_points,
    load_comparison,
    names_agree,
    round_tenth,
)
from attendee_tracker.store import load_live


def test_thresholds_are_the_decided_rules():
    assert GAP_POINTS == 15
    assert BOTH_MIN_FILL == 0.80
    assert MIN_HOME_GAMES == 3
    assert FILL_CAP == 1.0


def test_gap_thresholds_include_the_boundary_and_the_100_percent_cap():
    assert gap_points(0.95, 0.80) == 15
    assert classify_fills(0.95, 0.80) == (LABEL_FOOTBALL, 15)
    assert classify_fills(0.80, 0.95) == (LABEL_BASKETBALL, -15)
    # 14.9 points, both at or above 80%, stays inside the both-sports band.
    assert round_tenth(94.9 - 80.0) == 14.9
    assert classify_fills(0.949, 0.80) == (LABEL_BOTH, 14.9)
    assert classify_fills(0.80, 0.949) == (LABEL_BOTH, -14.9)
    assert classify_fills(0.80, 0.80) == (LABEL_BOTH, 0)
    assert classify_fills(0.799, 0.799) == (LABEL_NEUTRAL, 0)
    assert classify_fills(0.60, 0.55) == (LABEL_NEUTRAL, 5)
    # A 15-point gap is a lean even when both buildings are full.
    assert classify_fills(0.95, 0.80)[0] == LABEL_FOOTBALL
    # Real averages can pass 100%. The label uses each fill capped at 100%.
    assert classify_fills(1.10, 0.96) == (LABEL_BOTH, 4)
    assert classify_fills(1.30, 0.70) == (LABEL_FOOTBALL, 30)
    assert classify_fills(1.05, 1.02) == (LABEL_BOTH, 0)
    assert classify_fills(0.70, 1.40) == (LABEL_BASKETBALL, -30)


def test_minimum_games_missing_capacity_and_pro_stadiums_are_not_classified():
    football, basketball = _payloads(
        [
            _fb(1, "Ready", fill=0.90, games=3),
            _fb(2, "Short football", fill=0.90, games=2),
            _fb(3, "Short basketball", fill=0.90, games=3),
            _fb(4, "No basketball capacity", fill=0.90, games=4),
            _fb(5, "Young and no capacity", fill=0.90, games=1),
            _fb(6, "No football capacity", fill=None, games=4, capacity=None),
            _fb(7, "Temple", fill=0.95, games=6, pro=True),
            _fb(8, "Edge", fill=0.90, games=3),
        ],
        [
            _bb(1, "Ready", fill=0.40, games=3),
            _bb(2, "Short football", fill=0.40, games=5),
            _bb(3, "Short basketball", fill=0.40, games=2),
            _bb(4, "No basketball capacity", fill=None, games=4, capacity=None),
            _bb(5, "Young and no capacity", fill=None, games=1, capacity=None),
            _bb(6, "No football capacity", fill=0.50, games=4),
            _bb(7, "Temple", fill=0.30, games=6),
            _bb(8, "Edge", fill=0.40, games=3),
        ],
    )
    result = compare(football, basketball)
    assert [row["school"] for row in result["schools"]] == ["Edge", "Ready"]
    assert {row["school"] for row in result["not_enough_games"]} == {"Short football", "Short basketball"}
    assert [row["school"] for row in result["pro_shared_stadiums"]] == ["Temple"]
    assert result["pro_shared_stadiums"][0]["football_games"] == 6
    assert result["pro_shared_stadiums"][0]["basketball_games"] == 6
    missing = {row["school"]: row["reason"] for row in result["missing_capacity"]}
    assert missing == {
        "No basketball capacity": REASON_NO_BASKETBALL_CAPACITY,
        "Young and no capacity": REASON_NO_BASKETBALL_CAPACITY,
        "No football capacity": "no_football_capacity",
    }
    assert result["counts"]["football_programs"] == 8
    assert result["counts"]["classified"] == 2
    assert result["counts"]["not_enough_games"] == 2
    assert result["counts"]["pro_shared_stadium"] == 1
    assert result["counts"]["missing_capacity"] == 3
    assert result["unmatched"] == []
    text = " ".join(result["rules"])
    assert "15" in text and "80" in text and "3" in text and "100%" in text


def test_displayed_fill_stays_above_capacity_while_the_label_uses_the_cap():
    result = compare(*_payloads(
        [_fb(1, "Packed", fill=1.10, games=4)],
        [_bb(1, "Packed", fill=0.96, games=4)],
    ))
    row = result["schools"][0]
    assert row["football_fill"] == 1.1
    assert row["basketball_fill"] == 0.96
    assert row["gap"] == 4
    assert row["label"] == LABEL_BOTH


def test_pairing_prefers_espn_id_and_falls_back_on_one_name():
    assert names_agree("Ole Miss", "Mississippi")
    assert names_agree("USC", "Southern California")
    assert names_agree("Hawai'i", "Hawaii")
    assert names_agree("San José State", "San Jose State")
    assert names_agree("Texas A&M", "Texas A&M")
    assert not names_agree("Miami", "Miami (OH)")
    assert not names_agree("Georgia", "Georgia Tech")
    assert not names_agree("USC", "South Carolina")
    assert not names_agree("Mississippi", "Mississippi State")
    assert not names_agree("UConn", "Central Connecticut")
    assert not names_agree("UMass", "UMass Lowell")
    assert not names_agree("Louisiana", "Louisiana Tech")
    assert not names_agree("Texas", "Texas A&M")

    result = compare(*_payloads(
        [
            _fb(5, "Alpha"),
            _fb(8, "Beta"),
            _fb(19, "Ole Miss"),
            _fb(2390, "Miami"),
            _fb(3, "Springfield"),
            _fb(40, "Gamma"),
            _fb(9, "Alpha"),
        ],
        [
            _bb(5, "Alpha"),
            _bb(8, "Beta"),
            _bb(77, "Mississippi"),
            _bb(193, "Miami (OH)"),
            _bb(4, "Springfield"),
            _bb(6, "Springfield"),
            _bb(40, "Delta"),
            _bb(41, "Elsewhere"),
        ],
    ))
    rows = {row["school"]: row for row in result["schools"]}
    assert rows["Alpha"]["match"] == MATCH_ID
    assert rows["Alpha"]["football_id"] == "5"
    assert rows["Alpha"]["basketball_id"] == "5"
    assert rows["Beta"]["match"] == MATCH_ID
    ole = rows["Ole Miss"]
    assert ole["match"] == MATCH_NAME
    assert ole["football_id"] == "19"
    assert ole["basketball_id"] == "77"
    assert ole["basketball_school"] == "Mississippi"
    reasons = {row["school"]: row["unmatched_reason"] for row in result["unmatched"]}
    assert reasons["Miami"] == REASON_NO_TEAM
    assert reasons["Springfield"] == REASON_AMBIGUOUS
    assert reasons["Gamma"] == REASON_ID_DISAGREED
    assert reasons["Alpha"] == REASON_NO_TEAM
    assert all(row["basketball_school"] != "Miami (OH)" for row in result["schools"])
    assert all(row.get("basketball_school") != "Delta" for row in result["schools"] + result["unmatched"])


def test_a_disagreeing_espn_id_can_fall_through_to_a_unique_name():
    result = compare(*_payloads(
        [_fb(5, "Alpha", fill=0.90)],
        [_bb(5, "Delta", fill=0.10), _bb(9, "Alpha", fill=0.40)],
    ))
    assert result["unmatched"] == []
    row = result["schools"][0]
    assert row["match"] == MATCH_NAME
    assert row["basketball_id"] == "9"
    assert row["basketball_school"] == "Alpha"
    assert row["label"] == LABEL_FOOTBALL


def test_aliases_do_not_merge_two_schools_in_the_caches():
    basketball_names = [team["school"] for team in load_cache(2027)["teams"]]
    football_names = [team["school"] for team in load_live(2026)["teams"]]
    for names in (basketball_names, football_names):
        folded = defaultdict(set)
        for name in names:
            folded[canonical_name(name)].add(name)
        collapsed = {key: value for key, value in folded.items() if len(value) > 1}
        assert collapsed == {}


def test_early_season_note_and_covid_omission():
    early = compare(*_payloads([_fb(1, "Alpha")], [_bb(1, "Alpha")], in_progress=True))
    assert early["early_season"] is True
    assert "still early" in early["note"]
    assert early["pairing"] == "2026 football paired with 2026-27 men's basketball."
    quiet = compare(*_payloads([_fb(1, "Alpha")], [_bb(1, "Alpha")], in_progress=False))
    assert quiet["note"] == ""
    covid = compare(
        {"meta": {"season": 2020, "attendance_omitted": "covid"}, "schools": [_fb(1, "Alpha", fill=0.9)]},
        {"meta": {"season": 2021, "label": "2020-21", "in_progress": False}, "schools": [_bb(1, "Alpha")]},
    )
    assert covid["omitted"] == "covid"
    assert covid["schools"] == []
    assert "COVID" in covid["note"]


def test_live_seasons_pair_every_football_school_and_obey_the_rules():
    for year in (2026, 2025):
        body = load_comparison(year)
        assert body["football_season"] == year
        assert body["basketball_season"] == year + 1
        assert body["omitted"] is None
        buckets = (
            body["schools"]
            + body["not_enough_games"]
            + body["pro_shared_stadiums"]
            + body["missing_capacity"]
            + body["unmatched"]
        )
        counts = body["counts"]
        assert counts["football_programs"] == len(buckets)
        assert counts["classified"] == len(body["schools"])
        assert (
            counts["football_school"]
            + counts["basketball_school"]
            + counts["both"]
            + counts["no_clear_lean"]
        ) == counts["classified"]
        names = [row["school"] for row in buckets]
        assert len(names) == len(set(names))
        cached = {team["school"] for team in load_live(year)["teams"]}
        assert set(names) == cached
        assert body["unmatched"] == []
        pro = {row["school"] for row in body["pro_shared_stadiums"]}
        assert {"Miami", "Pittsburgh", "South Florida", "Temple", "UNLV"} <= pro
        assert pro.isdisjoint({row["school"] for row in body["schools"]})
        florida = next(row for row in body["missing_capacity"] if row["school"] == "Florida")
        assert florida["reason"] == REASON_NO_BASKETBALL_CAPACITY
        assert florida["basketball_arena"] == "Tower Hill Arena"
        assert florida["match"] == MATCH_ID
        for row in body["schools"]:
            label, gap = classify_fills(row["football_fill"], row["basketball_fill"])
            assert row["label"] == label
            assert row["gap"] == gap
            assert row["football_games"] >= MIN_HOME_GAMES
            assert row["basketball_games"] >= MIN_HOME_GAMES
            assert row["match"] == MATCH_ID
            assert row["football_id"] == row["basketball_id"]
            assert names_agree(row["school"], row["basketball_school"])
        for name in ("James Madison", "Kansas", "Texas"):
            row = next(item for item in body["schools"] if item["school"] == name)
            assert row["match"] == MATCH_ID
        if year == 2026:
            assert body["early_season"] is True
            assert "still early" in body["note"]
        else:
            assert body["early_season"] is False


def test_api_sport_lean_classifies_a_fixture_and_reports_the_edges(monkeypatch, tmp_path):
    monkeypatch.setenv("ATTENDEE_DATA_DIR", str(tmp_path))
    _write_fixture(tmp_path)
    client = TestClient(app)
    response = client.get("/api/analysis/sport-lean?football_year=2024")
    assert response.status_code == 200
    body = response.json()
    assert body["football_season"] == 2024
    assert body["basketball_season"] == 2025
    assert body["basketball_label"] == "2024-25"
    assert "still early" in body["note"]
    by_school = {row["school"]: row for row in body["schools"]}
    assert by_school["Alpha"]["label"] == LABEL_FOOTBALL
    assert by_school["Alpha"]["gap"] == 15
    assert by_school["Alpha"]["football_stadium"] == "Alpha Stadium"
    assert by_school["Alpha"]["basketball_arena"] == "Alpha Arena"
    assert by_school["Bothwell"]["label"] == LABEL_BOTH
    assert by_school["Hoops"]["label"] == LABEL_BASKETBALL
    assert by_school["Hoops"]["gap"] == -40
    assert by_school["Even"]["label"] == LABEL_NEUTRAL
    over = by_school["Over"]
    assert over["football_fill"] == pytest.approx(1.1)
    assert over["label"] == LABEL_BOTH
    assert over["gap"] == 4
    assert by_school["Ole Miss"]["match"] == MATCH_NAME
    assert by_school["Ole Miss"]["basketball_school"] == "Mississippi"
    assert {row["school"] for row in body["not_enough_games"]} == {"Short"}
    assert body["not_enough_games"][0]["basketball_games"] == 2
    assert [row["school"] for row in body["pro_shared_stadiums"]] == ["Pro"]
    assert body["pro_shared_stadiums"][0]["football_stadium"] == "Lincoln Financial Field"
    missing = body["missing_capacity"]
    assert [row["school"] for row in missing] == ["Nocap"]
    assert missing[0]["reason"] == REASON_NO_BASKETBALL_CAPACITY
    assert missing[0]["basketball_arena"] == "Open Gym"
    reasons = {row["school"]: row["unmatched_reason"] for row in body["unmatched"]}
    assert reasons["Miami"] == REASON_NO_TEAM
    assert reasons["Gamma"] == REASON_ID_DISAGREED
    assert "Miami (OH)" not in {row.get("basketball_school") for row in body["schools"]}
    counts = body["counts"]
    assert counts["football_programs"] == 11
    assert counts["classified"] == 6
    assert counts["football_school"] == 2
    assert counts["basketball_school"] == 1
    assert counts["both"] == 2
    assert counts["no_clear_lean"] == 1
    assert counts["pro_shared_stadium"] == 1
    assert counts["missing_capacity"] == 1
    assert counts["not_enough_games"] == 1
    assert counts["unmatched"] == 2
    assert '"attendance": 0' not in response.text


def test_api_rejects_a_bad_year_and_a_missing_cache(monkeypatch, tmp_path):
    monkeypatch.setenv("ATTENDEE_DATA_DIR", str(tmp_path))
    client = TestClient(app)
    bad = client.get("/api/analysis/sport-lean?football_year=1800")
    assert bad.status_code == 400
    missing = client.get("/api/analysis/sport-lean?football_year=2018")
    assert missing.status_code == 404
    assert "not fabricated" in missing.json()["message"]

    live = tmp_path / "live"
    live.mkdir()
    (live / "2018.json").write_text(json.dumps({"source": "cfbd", "season": 2018, "teams": []}), encoding="utf-8")
    basketball = client.get("/api/analysis/sport-lean?football_year=2018")
    assert basketball.status_code == 404
    assert "basketball" in basketball.json()["message"].casefold()
    assert "not fabricated" in basketball.json()["message"]

    (live / "2020.json").write_text(
        json.dumps({"source": "cfbd", "season": 2020, "teams": [], "games": []}),
        encoding="utf-8",
    )
    covid = client.get("/api/analysis/sport-lean?football_year=2020")
    assert covid.status_code == 200
    body = covid.json()
    assert body["omitted"] == "covid"
    assert body["schools"] == []
    assert "COVID" in body["note"]


def _payloads(football_rows, basketball_rows, *, in_progress=False, fb_year=2026, bb_year=2027):
    return (
        {"meta": {"season": fb_year, "attendance_omitted": None}, "schools": football_rows},
        {
            "meta": {"season": bb_year, "label": "2026-27", "in_progress": in_progress},
            "schools": basketball_rows,
        },
    )


def _fb(team_id, school, *, fill=0.90, games=4, capacity=10000, pro=False):
    return {
        "id": team_id,
        "slug": school.casefold().replace(" ", "-"),
        "school": school,
        "conference": "SEC",
        "logo": None,
        "color": "#112233",
        "abbreviation": "AB",
        "stadium": "Lincoln Financial Field" if pro else f"{school} Stadium",
        "capacity": capacity,
        "reported_home_games": games,
        "avg_capacity_pct": fill,
        "pro_shared_stadium": pro,
        "pro_stadium_note": "NFL stadium (Eagles / Lincoln Financial)" if pro else None,
    }


def _bb(team_id, school, *, fill=0.40, games=4, capacity=8000, arena=None):
    return {
        "id": str(team_id),
        "slug": school.casefold().replace(" ", "-"),
        "school": school,
        "arena": arena or f"{school} Arena",
        "capacity": capacity,
        "reported_home_games": games,
        "avg_capacity_pct": fill,
    }


def _write_fixture(root):
    teams = [
        ("10", "Alpha", 9500, 8000, "Alpha Stadium", 10000, "SEC", False),
        ("12", "Bothwell", 9000, 8800, "Bothwell Stadium", 10000, "Big Ten", False),
        ("13", "Hoops", 5000, 9000, "Hoops Stadium", 10000, "Big 12", False),
        ("14", "Even", 6000, 5500, "Even Stadium", 10000, "ACC", False),
        ("15", "Over", 11000, 9600, "Over Stadium", 10000, "SEC", False),
        ("19", "Ole Miss", 7000, 4000, "Vaught-Hemingway Stadium", 10000, "SEC", False),
        ("16", "Short", 8000, 7000, "Short Stadium", 10000, "Sun Belt", False),
        ("18", "Pro", 9000, 3000, "Lincoln Financial Field", 60000, "AAC", True),
        ("17", "Nocap", 8000, 2000, "Nocap Stadium", 10000, "SEC", False),
        ("2390", "Miami", 8000, None, "Miami Stadium", 10000, "ACC", False),
        ("40", "Gamma", 8000, None, "Gamma Stadium", 10000, "ACC", False),
    ]
    football_teams = []
    football_games = []
    basketball_teams = []
    basketball_games = []
    arenas = {}
    game_id = 1
    for team_id, school, fb_crowd, bb_crowd, stadium, capacity, conference, pro in teams:
        football_teams.append({
            "id": int(team_id),
            "school": school,
            "conference": conference,
            "color": "#123456",
            "abbreviation": school[:3].upper(),
            "venue_id": 5000 + int(team_id),
            "stadium": stadium,
            "capacity": capacity,
            "city": "City",
            "state": "ST",
        })
        fb_games = 3
        for week in range(1, fb_games + 1):
            football_games.append({
                "id": game_id,
                "season": 2024,
                "week": week,
                "season_type": "regular",
                "start_date": f"2024-09-{week:02d}T23:30:00Z",
                "completed": True,
                "neutral_site": False,
                "attendance": fb_crowd,
                "venue_id": 5000 + int(team_id),
                "venue": stadium,
                "home_id": int(team_id),
                "home_team": school,
                "home_points": 21,
                "away_id": 9000 + game_id,
                "away_team": "Visitor",
                "away_points": 14,
            })
            game_id += 1
        if school == "Miami":
            continue
        bb_id = "77" if school == "Ole Miss" else ("41" if school == "Gamma" else team_id)
        bb_name = "Mississippi" if school == "Ole Miss" else ("Delta" if school == "Gamma" else school)
        if school == "Gamma":
            # The ESPN id belongs to a different school. Gamma itself is absent.
            basketball_teams.append(_cache_team("40", "Delta", "ACC"))
            _add_basketball_games(basketball_games, "40", "Delta", 5000, 3)
            arenas["40"] = _arena("40", "Delta", "Delta Arena", 10000)
            continue
        bb_games = 2 if school == "Short" else 3
        basketball_teams.append(_cache_team(bb_id, bb_name, conference))
        if bb_crowd is not None:
            _add_basketball_games(basketball_games, bb_id, bb_name, bb_crowd, bb_games)
        arena_capacity = None if school == "Nocap" else 10000
        arena_name = "Open Gym" if school == "Nocap" else f"{bb_name} Arena"
        arenas[str(bb_id)] = _arena(str(bb_id), bb_name, arena_name, arena_capacity)
    # Miami (OH) is a different program and must not absorb Miami.
    basketball_teams.append(_cache_team("193", "Miami (OH)", "MAC"))
    _add_basketball_games(basketball_games, "193", "Miami (OH)", 3000, 3)
    arenas["193"] = _arena("193", "Miami (OH)", "Millett Hall", 10000)

    live = root / "live"
    live.mkdir(parents=True)
    (live / "2024.json").write_text(json.dumps({
        "source": "cfbd",
        "synthetic": False,
        "season": 2024,
        "teams": football_teams,
        "venues": [
            {"id": team["venue_id"], "name": team["stadium"], "capacity": team["capacity"]}
            for team in football_teams
        ],
        "games": football_games,
        "records": [],
        "rankings": [],
    }), encoding="utf-8")
    basketball = root / "basketball"
    basketball.mkdir(parents=True)
    (basketball / "2025.json").write_text(json.dumps({
        "sport": "mens-college-basketball",
        "season": 2025,
        "label": "2024-25",
        "source": "espn",
        "in_progress": True,
        "teams": basketball_teams,
        "games": basketball_games,
        "attendance": {"home_games": len(basketball_games), "reported": len(basketball_games)},
    }), encoding="utf-8")
    (basketball / "arenas.json").write_text(json.dumps({"teams": arenas}), encoding="utf-8")


def _cache_team(team_id, school, conference):
    slug = school.casefold().replace("'", "").replace("(", "").replace(")", "")
    slug = "-".join(slug.split())
    return {
        "id": str(team_id),
        "school": school,
        "mascot": "Team",
        "abbreviation": school[:3].upper(),
        "conference": conference,
        "color": "#123456",
        "logo": None,
        "wins": 1,
        "losses": 1,
        "slug": slug,
        "off_arena_games": [],
    }


def _add_basketball_games(games, team_id, school, attendance, count):
    for index in range(count):
        games.append({
            "id": f"{team_id}-{index}",
            "date": f"2024-11-{index + 1:02d}T00:00Z",
            "home_id": str(team_id),
            "away_id": "999",
            "away_school": "Visitor",
            "venue": "Open Gym" if school == "Nocap" else f"{school} Arena",
            "attendance": attendance,
            "season_type": "regular",
            "home_score": 70,
            "away_score": 60,
            "result": "W",
        })


def _arena(team_id, school, name, capacity):
    return {
        "school": school,
        "records": [{
            "arena": name,
            "capacity": capacity,
            "source": "https://example.test/arena",
            "venues": [name],
        }],
    }
