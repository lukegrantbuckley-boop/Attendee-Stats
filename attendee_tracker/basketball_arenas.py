"""Home-arena name and maximum seating capacity for men's Division I basketball.

Football takes stadium capacity from College Football Data. ESPN does not
publish a basketball capacity, so this registry is checked in. Each figure
is the max seating of the building the site already counts as that team's
home arena (completed games at the team's own building). A second building,
such as Madison Square Garden or PeoplesBank Arena, is not given that
team's capacity.

Capacities are sourced. A team whose number could not be verified is stored
with a null capacity rather than a guess. Season rows exist only where the
counted home building changed (IU Indianapolis, Tarleton State).
"""

from __future__ import annotations

import json
import re
import unicodedata

from attendee_tracker.config import data_dir

LIST_SOURCE = "https://en.wikipedia.org/wiki/List_of_NCAA_Division_I_basketball_arenas"

_CACHE: dict = {"path": None, "teams": {}}


def arenas_path():
    return data_dir() / "basketball" / "arenas.json"


def _load() -> dict:
    path = arenas_path()
    key = str(path.resolve()) if path.exists() else str(path)
    if _CACHE["path"] == key:
        return _CACHE["teams"]
    teams: dict = {}
    if path.is_file():
        payload = json.loads(path.read_text(encoding="utf-8"))
        loaded = payload.get("teams") if isinstance(payload, dict) else None
        if isinstance(loaded, dict):
            teams = loaded
    _CACHE["path"] = key
    _CACHE["teams"] = teams
    return teams


def clear_cache() -> None:
    _CACHE["path"] = None
    _CACHE["teams"] = {}


def _squash(value: str | None) -> str:
    text = unicodedata.normalize("NFKD", value or "")
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = text.replace("’", "'").replace("‘", "'").replace("`", "'").replace("´", "'")
    text = text.casefold().replace("'", "")
    text = text.replace("&", " and ")
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return " ".join(text.split())


def _venue_matches(venue: str | None, record: dict) -> bool:
    if not venue:
        return False
    folded = _squash(venue)
    if not folded:
        return False
    names = [record.get("arena"), *(record.get("venues") or [])]
    for name in names:
        if name and _squash(name) == folded:
            return True
    return False


def resolve_arena(team_id: str | None, season: int | None, venue_name: str | None) -> dict | None:
    """The arena record for this team, or None when the team is not in the registry.

    A counted-game venue selects the record for that building. A different
    building's capacity is never borrowed. With no counted games, the record
    tagged for that season is used.
    """
    if team_id is None:
        return None
    team = _load().get(str(team_id))
    if not team:
        return None
    records = [row for row in team.get("records") or [] if isinstance(row, dict)]
    if not records:
        return None
    if venue_name:
        for record in records:
            if _venue_matches(venue_name, record):
                return record
        return {
            "arena": venue_name,
            "city": None,
            "state": None,
            "capacity": None,
            "source": None,
        }
    if season is not None:
        for record in records:
            seasons = record.get("seasons") or []
            if season in seasons:
                return record
    return records[0]


def capacity_percent(attendance: int | None, capacity: int | None) -> float | None:
    """Share of listed seats filled. Values over 1 are kept."""
    if not isinstance(attendance, int) or attendance <= 0:
        return None
    if not isinstance(capacity, int) or capacity <= 0:
        return None
    return attendance / capacity
