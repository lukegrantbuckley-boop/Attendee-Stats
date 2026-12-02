import json
from pathlib import Path

from fastapi.testclient import TestClient

from attendee_tracker.app import app
from attendee_tracker.basketball_valuations import (
    VALUATIONS_PATH,
    list_basketball_valuations,
)
from attendee_tracker.valuations import VALUATIONS_PATH as FOOTBALL_VALUATIONS_PATH

ROOT = Path(__file__).resolve().parent.parent
BASKETBALL_2026 = ROOT / "data" / "basketball" / "2026.json"
BASKETBALL_2027 = ROOT / "data" / "basketball" / "2027.json"

MONEY_FIELDS = (
    "school",
    "conference",
    "tier",
    "valuation_usd",
    "revenue_usd",
    "revenue_equals_expenses",
    "nil_kind",
    "nil_is_modeled",
    "cbs_range",
    "nil_budget_usd",
    "nil_range_low_usd",
    "nil_range_high_usd",
)


def _client():
    return TestClient(app)


def _numbers(value):
    found = []
    if isinstance(value, bool) or value is None:
        return found
    if isinstance(value, int):
        found.append(value)
    elif isinstance(value, dict):
        for item in value.values():
            found.extend(_numbers(item))
    elif isinstance(value, list):
        for item in value:
            found.extend(_numbers(item))
    return found


def _sources():
    return {
        "valuation": {"publisher": "WSJ", "url": "https://example.com/wsj"},
        "nil_cbs": {"publisher": "CBS", "url": "https://example.com/cbs"},
        "nil_modeled": {"publisher": "RosterIndex", "url": "https://example.com/ri"},
        "revenue": {"publisher": "EADA", "url": "https://example.com/eada"},
    }


def _school(**overrides):
    row = {
        "school": "Alpha",
        "conference": "ACC",
        "tier": "Power",
        "revenue_usd": 10,
        "expense_usd": 4,
        "revenue_equals_expenses": False,
        "cbs_range": "5-7M",
        "valuation_usd": None,
        "rosterindex_modeled_budget_usd": 9_000_000,
    }
    row.update(overrides)
    return row


def test_committed_counts_sources_and_display_rules():
    committed = json.loads(VALUATIONS_PATH.read_text(encoding="utf-8"))
    before = VALUATIONS_PATH.read_bytes()
    football_before = FOOTBALL_VALUATIONS_PATH.read_bytes()
    response = _client().get("/api/basketball/valuations")
    assert response.status_code == 200
    body = response.json()
    assert body["sort"] == "valuation"
    assert body["count"] == 93
    assert body["counts"] == {
        "schools": 93,
        "nil_cbs": 79,
        "nil_modeled": 14,
        "valuation": 24,
        "valuation_missing": 69,
        "revenue": 93,
        "revenue_equals_expenses": 40,
    }
    schools = body["schools"]
    assert len(schools) == 93
    by_file = {row["school"]: row for row in committed["schools"]}
    assert set(by_file) == {row["school"] for row in schools}
    conferences = {}
    for row in schools:
        source = by_file[row["school"]]
        conferences[row["conference"]] = conferences.get(row["conference"], 0) + 1
        assert row["revenue_usd"] == source["revenue_usd"]
        assert row["revenue_equals_expenses"] == (source["revenue_usd"] == source["expense_usd"])
        assert row["revenue_equals_expenses"] is source["revenue_equals_expenses"]
        assert row["valuation_usd"] == source["valuation_usd"]
        assert "expense_usd" not in row
        assert "rosterindex_modeled_budget_usd" not in row
        assert "rosterindex_yoy" not in row
        assert "rank_change_spots" not in row
        if source["cbs_range"]:
            assert row["nil_kind"] == "cbs_range"
            assert row["nil_is_modeled"] is False
            assert row["cbs_range"] == source["cbs_range"]
            assert row["nil_budget_usd"] is None
            displayed = {
                row["valuation_usd"],
                row["revenue_usd"],
                row["nil_range_low_usd"],
                row["nil_range_high_usd"],
                row["valuation_rank"],
            }
            modeled = source["rosterindex_modeled_budget_usd"]
            if modeled not in displayed:
                assert modeled not in _numbers(row)
            assert row["nil_source"]["url"] == "https://nil-ncaa.com/basketball/"
        else:
            assert row["conference"] == "Atlantic 10"
            assert row["nil_kind"] == "rosterindex_modeled"
            assert row["nil_is_modeled"] is True
            assert row["cbs_range"] is None
            assert row["nil_range_low_usd"] is None
            assert row["nil_budget_usd"] == source["rosterindex_modeled_budget_usd"]
            assert row["nil_source"]["url"] == "https://rosterindex.com/"
            assert row["nil_source"]["publisher"] == "RosterIndex"
    assert conferences == {
        "ACC": 18,
        "Big Ten": 18,
        "Big 12": 16,
        "SEC": 16,
        "Big East": 11,
        "Atlantic 10": 14,
    }
    assert body["sources"]["valuation"]["url"] == (
        "https://www.wsj.com/sports/basketball/ncaa-tournament-march-madness-ncaa-team-value-98c44e14"
    )
    assert body["sources"]["nil_cbs"]["url"] == "https://nil-ncaa.com/basketball/"
    assert body["sources"]["nil_modeled"]["url"] == "https://rosterindex.com/"
    assert body["sources"]["revenue"]["url"] == "https://ope.ed.gov/athletics/"
    assert body["sources"]["revenue"]["fiscal_year"] == "2024-25"
    assert VALUATIONS_PATH.read_bytes() == before
    assert FOOTBALL_VALUATIONS_PATH.read_bytes() == football_before


def test_valuation_sort_ranks_published_values_and_leaves_the_rest_last():
    body = _client().get("/api/basketball/valuations?sort=valuation").json()
    schools = body["schools"]
    assert schools[0]["school"] == "North Carolina"
    assert schools[0]["valuation_usd"] == 378_000_000
    assert schools[0]["valuation_rank"] == 1
    duke = next(row for row in schools if row["school"] == "Duke")
    assert duke["valuation_rank"] == 2
    assert duke["valuation_usd"] == 370_000_000
    miami = next(row for row in schools if row["school"] == "Miami")
    assert miami["valuation_usd"] is None
    assert miami["valuation_rank"] is None
    assert miami["cbs_range"] == "15-17M"
    valued = [row for row in schools if row["valuation_usd"] is not None]
    missing = [row for row in schools if row["valuation_usd"] is None]
    assert [row["valuation_usd"] for row in valued] == sorted(
        (row["valuation_usd"] for row in valued),
        reverse=True,
    )
    assert [row["valuation_rank"] for row in valued] == list(range(1, 25))
    assert [row["valuation_rank"] for row in missing] == [None] * 69
    assert [row["school"] for row in missing] == sorted(
        (row["school"] for row in missing),
        key=str.casefold,
    )
    assert schools.index(valued[-1]) < schools.index(missing[0])
    atlantic = [row for row in schools if row["conference"] == "Atlantic 10"]
    assert len(atlantic) == 14
    assert all(row["valuation_usd"] is None for row in atlantic)


def test_nil_sort_uses_the_cbs_range_and_not_the_modeled_budget():
    body = _client().get("/api/basketball/valuations?sort=NIL").json()
    assert body["sort"] == "nil"
    schools = body["schools"]
    assert [row["school"] for row in schools[:3]] == ["Florida", "Kentucky", "Louisville"]
    assert schools[0]["cbs_range"] == "24-25M"
    assert schools[0]["nil_range_low_usd"] == 24_000_000
    assert schools[0]["nil_range_high_usd"] == 25_000_000
    assert schools[0]["nil_budget_usd"] is None
    louisville = next(row for row in schools if row["school"] == "Louisville")
    assert louisville["nil_range_low_usd"] == 24_000_000
    assert louisville["nil_budget_usd"] is None
    assert schools[-1]["school"] == "La Salle"
    assert schools[-1]["nil_is_modeled"] is True
    assert schools[-1]["nil_budget_usd"] == 1_160_000
    lows = []
    for row in schools:
        if row["nil_kind"] == "cbs_range":
            lows.append(row["nil_range_low_usd"])
        else:
            lows.append(row["nil_budget_usd"])
    assert lows == sorted(lows, reverse=True)


def test_revenue_sort_orders_the_eada_figure():
    body = _client().get("/api/basketball/valuations?sort=revenue").json()
    assert body["sort"] == "revenue"
    schools = body["schools"]
    assert schools[0]["school"] == "Duke"
    assert schools[0]["revenue_usd"] == 52_729_506
    assert schools[0]["revenue_equals_expenses"] is False
    revenues = [row["revenue_usd"] for row in schools]
    assert revenues == sorted(revenues, reverse=True)
    assert all(isinstance(value, int) and value > 0 for value in revenues)
    wake = next(row for row in schools if row["school"] == "Wake Forest")
    assert wake["revenue_equals_expenses"] is True
    assert wake["valuation_usd"] == 72_000_000
    mason = next(row for row in schools if row["school"] == "George Mason")
    assert mason["nil_budget_usd"] == 3_310_000
    assert mason["revenue_equals_expenses"] is True
    assert mason["valuation_usd"] is None


def test_every_program_links_to_a_basketball_school():
    seasons = [
        json.loads(BASKETBALL_2026.read_text(encoding="utf-8")),
        json.loads(BASKETBALL_2027.read_text(encoding="utf-8")),
    ]
    teams = [{team["school"]: team for team in season["teams"]} for season in seasons]
    missing = []
    for row in _client().get("/api/basketball/valuations").json()["schools"]:
        for roster in teams:
            team = roster.get(row["school"])
            if team is None or team.get("slug") != row["slug"] or not row.get("logo"):
                missing.append(row["school"])
            elif team.get("logo") != row["logo"]:
                missing.append(row["school"])
    assert missing == []


def test_football_valuations_stay_on_their_own_endpoint():
    football = _client().get("/api/valuations")
    assert football.status_code == 200
    body = football.json()
    assert body["count"] == 68
    assert body["schools"][0]["school"] == "Texas"
    assert body["schools"][0]["valuation_usd"] == 2_460_000_000
    basketball = _client().get("/api/basketball/valuations").json()
    assert basketball["count"] == 93
    assert "Texas" in {row["school"] for row in basketball["schools"]}
    texas = next(row for row in basketball["schools"] if row["school"] == "Texas")
    assert texas["valuation_usd"] == 153_000_000
    assert texas["conference"] == "SEC"


def test_bad_sort_is_rejected_and_a_missing_file_is_not_filled_in(monkeypatch, tmp_path):
    response = _client().get("/api/basketball/valuations?sort=made-up")
    assert response.status_code == 400
    assert response.json()["error"] == "bad_sort"
    monkeypatch.setattr(
        "attendee_tracker.basketball_valuations.VALUATIONS_PATH",
        tmp_path / "missing.json",
    )
    missing = _client().get("/api/basketball/valuations")
    assert missing.status_code == 404
    assert missing.json()["error"] == "no_valuations"
    assert "not fabricated" in missing.json()["message"]


def test_sort_tie_break_does_not_turn_a_range_into_a_budget(tmp_path):
    path = tmp_path / "basketball.json"
    path.write_text(
        json.dumps(
            {
                "sources": _sources(),
                "schools": [
                    _school(
                        school="Zed",
                        valuation_usd=None,
                        revenue_usd=10,
                        expense_usd=4,
                        cbs_range="5-7M",
                        rosterindex_modeled_budget_usd=9_000_000,
                    ),
                    _school(
                        school="Amy",
                        conference="Atlantic 10",
                        tier="Big East / A-10",
                        valuation_usd=100,
                        revenue_usd=5,
                        expense_usd=5,
                        revenue_equals_expenses=True,
                        cbs_range=None,
                        rosterindex_modeled_budget_usd=2_000_000,
                    ),
                    _school(
                        school="Bob",
                        valuation_usd=100,
                        revenue_usd=9,
                        expense_usd=3,
                        cbs_range="24-25M",
                        rosterindex_modeled_budget_usd=50_000_000,
                    ),
                ],
            }
        ),
        encoding="utf-8",
    )
    by_value = list_basketball_valuations("valuation", path)
    assert [row["school"] for row in by_value["schools"]] == ["Amy", "Bob", "Zed"]
    assert [row["valuation_rank"] for row in by_value["schools"]] == [1, 1, None]
    assert by_value["schools"][-1]["valuation_usd"] is None
    by_nil = list_basketball_valuations("nil", path)
    assert [row["school"] for row in by_nil["schools"]] == ["Bob", "Zed", "Amy"]
    bob = by_nil["schools"][0]
    assert bob["nil_budget_usd"] is None
    assert bob["nil_range_low_usd"] == 24_000_000
    assert 50_000_000 not in _numbers(bob)
    assert by_nil["schools"][-1]["nil_budget_usd"] == 2_000_000
    by_revenue = list_basketball_valuations("revenue", path)
    assert [row["school"] for row in by_revenue["schools"]] == ["Zed", "Bob", "Amy"]


def test_a_revenue_flag_that_disagrees_with_the_dollars_is_rejected(tmp_path):
    path = tmp_path / "bad.json"
    path.write_text(
        json.dumps({"sources": _sources(), "schools": [_school(revenue_equals_expenses=True)]}),
        encoding="utf-8",
    )
    try:
        list_basketball_valuations("valuation", path)
    except Exception as exc:
        assert exc.code == "bad_valuations"
        assert "not fabricated" in exc.message
    else:
        raise AssertionError("a mismatched EADA flag was served")


def test_pages_expose_the_basketball_valuations_route():
    html = _client().get("/").text
    assert 'data-sport="basketball"' in html
    assert 'href="#/valuations"' in html
    app_js = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
    basketball_js = (ROOT / "web" / "basketball.js").read_text(encoding="utf-8")
    css = (ROOT / "web" / "styles.css").read_text(encoding="utf-8")
    assert "/basketball/valuations" in app_js
    assert "No public valuation" in basketball_js
    assert "nil-ncaa.com" in basketball_js
    assert "RosterIndex" in basketball_js
    assert "rev = exp" in basketball_js
    assert 'body[data-sport="basketball"] [data-nav="valuations"]' not in css
    assert 'body[data-sport="basketball"] [data-nav="analysis"]' in css
