"""CFP publication rules. Rankings stay on the AP poll until the first release."""

from datetime import date

from attendee_tracker.assemble import assemble
from attendee_tracker.cfp import cfp_is_available, first_release_date, public_poll, snapshot_from_cfbd_weeks
from attendee_tracker.store import load_live


def test_first_release_is_the_first_tuesday_in_november():
    assert first_release_date(2026) == date(2026, 11, 3)
    assert first_release_date(2025) == date(2025, 11, 4)


def test_cfp_before_the_first_release_stays_on_the_ap_poll():
    early = {
        "season": 2026,
        "poll_type": "cfp",
        "released_at": "2026-10-20T08:00:00Z",
        "teams": [{"rank": 1, "school": "Georgia"}],
    }
    assert cfp_is_available(early, 2026) is False
    assert public_poll(early, 2026) == "AP"
    ready = dict(early, released_at="2026-11-10T08:00:00Z")
    assert cfp_is_available(ready, 2026) is True
    assert public_poll(ready, 2026) == "CFP"


def test_cfbd_backup_ignores_the_ap_poll():
    weeks = [
        {
            "season": 2026,
            "week": 11,
            "date": "2026-11-10T08:00:00Z",
            "polls": [
                {"poll": "AP Top 25", "ranks": [{"rank": 1, "school": "Wrong", "teamId": 1}]},
                {
                    "poll": "Playoff Committee Rankings",
                    "ranks": [{"rank": 1, "school": "Georgia", "teamId": 61, "conference": "SEC", "record": "8-1"}],
                },
            ],
        }
    ]
    snapshot = snapshot_from_cfbd_weeks(weeks, 2026)
    assert snapshot["teams"][0]["school"] == "Georgia"
    assert snapshot["teams"][0]["team_id"] == 61


def test_live_season_publishes_cfp_and_keeps_ap_on_the_school():
    raw = load_live(2026)
    view = assemble(raw)
    assert view["meta"]["public_poll"] == "CFP"
    ranked = [school for school in view["schools"] if school.get("cfp_rank") == 1]
    assert ranked
    assert ranked[0]["public_rank"] == 1
    assert ranked[0]["public_poll"] == "CFP"
    assert "ap_rank" in ranked[0]
    prior = assemble(load_live(2025))
    assert prior["meta"]["public_poll"] == "CFP"
    assert prior["meta"]["rank_note"] is None
