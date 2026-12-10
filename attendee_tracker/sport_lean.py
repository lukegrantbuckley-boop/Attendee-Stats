"""Pair each FBS football program with its men's basketball team.

The comparison is average home capacity filled. Football comes from the
season cache. Basketball comes from the ESPN cache for the season that
starts that fall: 2026 football with 2026-27 basketball. A school is
matched on the ESPN team id first. A name is used only when that id is
missing or points at a different school, and only when one basketball
program has that name.

Gap is football fill minus basketball fill, in percentage points. Each
fill is capped at 100% before the gap and the label are chosen. The
numbers stored for display are the real averages, including a crowd
over capacity.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections import Counter, defaultdict

from attendee_tracker.basketball import assemble_season as assemble_basketball_season
from attendee_tracker.basketball import load_cache as load_basketball_cache
from attendee_tracker.conferences import conference_sort_index
from attendee_tracker.excluded_years import COVID_OMISSION, attendance_year_omitted
from attendee_tracker.store import load_live

# Decided rules. The page prints these, and the chart bands use them.
GAP_POINTS = 15
BOTH_MIN_FILL = 0.80
MIN_HOME_GAMES = 3
FILL_CAP = 1.0

LABEL_FOOTBALL = "Football School"
LABEL_BASKETBALL = "Basketball School"
LABEL_BOTH = "Football & Basketball School"
LABEL_NEUTRAL = "No clear lean"

MATCH_ID = "espn_id"
MATCH_NAME = "name"

REASON_NO_TEAM = "no_basketball_team"
REASON_ID_DISAGREED = "espn_id_name_disagreed"
REASON_AMBIGUOUS = "ambiguous_name"
REASON_NO_BASKETBALL_CAPACITY = "no_basketball_capacity"
REASON_NO_FOOTBALL_CAPACITY = "no_football_capacity"
REASON_NO_CAPACITY = "no_capacity"

# Alternate display names for one program. The value is the canonical name.
# A name is never folded into a different school: "Miami" is not "Miami (OH)",
# and "USC" is not "South Carolina". The live caches are checked for that.
_NAME_ALIASES = {
    "ole miss": "mississippi",
    "app state": "appalachian state",
    "southern miss": "southern mississippi",
    "ul monroe": "louisiana monroe",
    "la monroe": "louisiana monroe",
    "umass": "massachusetts",
    "uconn": "connecticut",
    "pitt": "pittsburgh",
    "usc": "southern california",
    "lsu": "louisiana state",
    "ucf": "central florida",
    "usf": "south florida",
    "fau": "florida atlantic",
    "fiu": "florida international",
    "utsa": "texas san antonio",
    "ut san antonio": "texas san antonio",
    "utep": "texas el paso",
    "uab": "alabama birmingham",
    "alabama at birmingham": "alabama birmingham",
    "smu": "southern methodist",
    "tcu": "texas christian",
    "byu": "brigham young",
    "unlv": "nevada las vegas",
    "middle tennessee": "middle tennessee state",
    "sam houston": "sam houston state",
}


class SportLeanError(Exception):
    def __init__(self, code: str, message: str, status: int):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def basketball_season_for(football_year: int) -> int:
    """The men's basketball season that starts in that football fall.

    ESPN numbers basketball by the year it ends, so 2026 football pairs
    with basketball 2027 (2026-27).
    """
    return int(football_year) + 1


def normalize_school_name(name: str | None) -> str:
    text = unicodedata.normalize("NFKD", name or "")
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = text.replace("’", "'").replace("‘", "'").replace("`", "'").replace("´", "'")
    text = text.casefold().replace("'", "")
    text = text.replace("&", " and ")
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return " ".join(text.split())


def canonical_name(name: str | None) -> str:
    key = normalize_school_name(name)
    if not key:
        return ""
    return _NAME_ALIASES.get(key, key)


def names_agree(left: str | None, right: str | None) -> bool:
    folded_left = canonical_name(left)
    folded_right = canonical_name(right)
    return bool(folded_left) and folded_left == folded_right


def round_tenth(value: float) -> float:
    """Half up to one decimal. A hair under n.5 from binary float still rounds up."""
    sign = 1.0 if value >= 0 else -1.0
    rounded = math.floor(abs(value) * 10 + 0.5 + 1e-9) / 10.0
    result = sign * rounded
    if result == 0:
        return 0.0
    return result


def capped_percent(fill: float) -> float:
    return round_tenth(min(float(fill), FILL_CAP) * 100)


def gap_points(football_fill: float, basketball_fill: float) -> float:
    """Football minus basketball, in percentage points, after the 100% cap."""
    return round_tenth(capped_percent(football_fill) - capped_percent(basketball_fill))


def _high(fill: float) -> bool:
    return capped_percent(fill) + 1e-9 >= BOTH_MIN_FILL * 100


def classify_fills(football_fill: float, basketball_fill: float) -> tuple[str, float]:
    gap = gap_points(football_fill, basketball_fill)
    if gap >= GAP_POINTS:
        return LABEL_FOOTBALL, gap
    if gap <= -GAP_POINTS:
        return LABEL_BASKETBALL, gap
    if abs(gap) < GAP_POINTS and _high(football_fill) and _high(basketball_fill):
        return LABEL_BOTH, gap
    return LABEL_NEUTRAL, gap


def rules_text() -> list[str]:
    both = int(BOTH_MIN_FILL * 100)
    cap = int(FILL_CAP * 100)
    return [
        (
            f"Gap is football home fill minus basketball home fill, in percentage points. "
            f"Each fill is capped at {cap}% before that gap is measured. "
            "The chart and the table show the real average, including a crowd reported over capacity."
        ),
        (
            f"A gap of {GAP_POINTS} points or more is a {LABEL_FOOTBALL}. "
            f"A gap of −{GAP_POINTS} points or more is a {LABEL_BASKETBALL}. "
            f"A gap under {GAP_POINTS} points, with both sports at {both}% or higher, "
            f"is a {LABEL_BOTH}. Anything else with enough games is {LABEL_NEUTRAL}."
        ),
        (
            f"Each sport needs at least {MIN_HOME_GAMES} reported home games. "
            "Schools short of that stay off the chart. "
            "A football home in a shared NFL stadium is left out, because that capacity is the pro building. "
            "A school with no basketball capacity is not classified."
        ),
    ]


def compare(football: dict, basketball: dict) -> dict:
    """Build the comparison from two already-assembled season payloads."""
    fb_meta = football.get("meta") or {}
    bb_meta = basketball.get("meta") or {}
    fb_year = fb_meta.get("season")
    bb_year = bb_meta.get("season")
    bb_label = bb_meta.get("label") or _fallback_label(bb_year)
    if fb_meta.get("attendance_omitted") == COVID_OMISSION or attendance_year_omitted(fb_year):
        return _empty_payload(fb_year, bb_year, bb_label, omitted=COVID_OMISSION)
    pairs = pair_schools(list(football.get("schools") or []), list(basketball.get("schools") or []))
    classified = []
    not_enough = []
    pro_rows = []
    missing = []
    unmatched = []
    for pair in pairs:
        status, row = _classify_pair(pair)
        if status == "classified":
            classified.append(row)
        elif status == "not_enough_games":
            not_enough.append(row)
        elif status == "pro_shared_stadium":
            pro_rows.append(row)
        elif status == "missing_capacity":
            missing.append(row)
        else:
            unmatched.append(row)
    classified.sort(key=_school_key)
    not_enough.sort(key=_school_key)
    pro_rows.sort(key=_school_key)
    missing.sort(key=_school_key)
    unmatched.sort(key=_school_key)
    counts = _counts(classified, not_enough, pro_rows, missing, unmatched)
    early = bool(bb_meta.get("in_progress"))
    return {
        "football_season": fb_year,
        "basketball_season": bb_year,
        "basketball_label": bb_label,
        "pairing": _pairing_sentence(fb_year, bb_label),
        "early_season": early,
        "note": _early_sentence(bb_label) if early else "",
        "omitted": None,
        "thresholds": _thresholds(),
        "rules": rules_text(),
        "counts": counts,
        "conferences": _conferences(classified),
        "schools": classified,
        "not_enough_games": not_enough,
        "pro_shared_stadiums": pro_rows,
        "missing_capacity": missing,
        "unmatched": unmatched,
    }


def pair_schools(football: list[dict], basketball: list[dict]) -> list[dict]:
    """Match football programs to basketball programs.

    ESPN id wins when the names agree. A unique canonical name is the
    fallback. Two candidates, or an id that belongs to a different school
    with no unique name left over, stay unmatched.
    """
    id_counts = Counter(_team_id(row.get("id")) for row in basketball)
    by_id = {}
    for row in basketball:
        ident = _team_id(row.get("id"))
        if ident and id_counts[ident] == 1:
            by_id[ident] = row

    ordered = sorted(
        football,
        key=lambda row: (canonical_name(row.get("school")), _team_id(row.get("id")) or ""),
    )
    used: set[int] = set()
    pending: list[tuple[int, dict, bool]] = []
    paired: list[dict | None] = [None] * len(ordered)
    for index, fb in enumerate(ordered):
        ident = _team_id(fb.get("id"))
        candidate = by_id.get(ident) if ident else None
        if candidate is not None and names_agree(fb.get("school"), candidate.get("school")):
            paired[index] = _link(fb, candidate, MATCH_ID, None)
            used.add(id(candidate))
        else:
            pending.append((index, fb, candidate is not None))

    by_name: dict[str, list[dict]] = defaultdict(list)
    for row in basketball:
        if id(row) in used:
            continue
        key = canonical_name(row.get("school"))
        if key:
            by_name[key].append(row)

    for index, fb, id_disagreed in pending:
        key = canonical_name(fb.get("school"))
        candidates = [row for row in by_name.get(key, []) if id(row) not in used] if key else []
        if len(candidates) == 1:
            chosen = candidates[0]
            paired[index] = _link(fb, chosen, MATCH_NAME, None)
            used.add(id(chosen))
            continue
        if len(candidates) > 1:
            reason = REASON_AMBIGUOUS
        elif id_disagreed:
            reason = REASON_ID_DISAGREED
        else:
            reason = REASON_NO_TEAM
        paired[index] = _link(fb, None, None, reason)
    return [row for row in paired if row is not None]


def load_comparison(football_year: int) -> dict:
    """Read the committed caches and compare them. Sample data is not used."""
    if attendance_year_omitted(football_year):
        try:
            raw = load_live(football_year)
        except ValueError as exc:
            raise SportLeanError("bad_cache", str(exc), 500) from exc
        if raw is None:
            raise SportLeanError("no_cache", _missing_football(football_year), 404)
        bb_year = basketball_season_for(football_year)
        return _empty_payload(football_year, bb_year, _fallback_label(bb_year), omitted=COVID_OMISSION)
    try:
        raw = load_live(football_year)
    except ValueError as exc:
        raise SportLeanError("bad_cache", str(exc), 500) from exc
    if raw is None:
        raise SportLeanError("no_cache", _missing_football(football_year), 404)
    bb_year = basketball_season_for(football_year)
    try:
        cache = load_basketball_cache(bb_year)
    except ValueError as exc:
        raise SportLeanError("bad_cache", str(exc), 500) from exc
    if cache is None:
        raise SportLeanError("no_cache", _missing_basketball(football_year, bb_year), 404)
    from attendee_tracker.assemble import assemble

    return compare(assemble(raw), assemble_basketball_season(cache))


def _classify_pair(pair: dict) -> tuple[str, dict]:
    fb = pair["football"]
    bb = pair["basketball"]
    base = _football_fields(fb)
    base["match"] = pair["match"]
    base["unmatched_reason"] = pair["reason"]
    if bb is not None:
        base.update(_basketball_fields(bb))
    if fb.get("pro_shared_stadium"):
        base["pro_stadium_note"] = fb.get("pro_stadium_note")
        return "pro_shared_stadium", base
    if bb is None:
        return "unmatched", base
    fb_fill = _as_fill(fb.get("avg_capacity_pct"))
    bb_fill = _as_fill(bb.get("avg_capacity_pct"))
    fb_games = base["football_games"]
    bb_games = base["basketball_games"]
    # Basketball capacity is the registry figure. A fill with no listed
    # capacity is not classified. Football can classify from the fill alone
    # when the season cache already turned a crowd into a percentage.
    has_bb_capacity = _has_capacity(bb.get("capacity"))
    has_fb_capacity = _has_capacity(fb.get("capacity")) or fb_fill is not None
    if not has_bb_capacity or not has_fb_capacity:
        base["reason"] = _capacity_reason(has_fb_capacity, has_bb_capacity)
        return "missing_capacity", base
    if fb_games < MIN_HOME_GAMES or bb_games < MIN_HOME_GAMES:
        return "not_enough_games", base
    if fb_fill is None or bb_fill is None:
        base["reason"] = _capacity_reason(fb_fill is not None, bb_fill is not None)
        return "missing_capacity", base
    stored_fb = round(fb_fill, 4)
    stored_bb = round(bb_fill, 4)
    label, gap = classify_fills(stored_fb, stored_bb)
    base["football_fill"] = stored_fb
    base["basketball_fill"] = stored_bb
    base["gap"] = gap
    base["label"] = label
    return "classified", base


def _link(fb: dict, bb: dict | None, match: str | None, reason: str | None) -> dict:
    return {"football": fb, "basketball": bb, "match": match, "reason": reason}


def _football_fields(fb: dict) -> dict:
    return {
        "slug": fb.get("slug"),
        "school": fb.get("school"),
        "conference": fb.get("conference"),
        "logo": fb.get("logo"),
        "color": fb.get("color") or "#1e3a5f",
        "abbreviation": fb.get("abbreviation"),
        "football_id": _team_id(fb.get("id")),
        "football_stadium": fb.get("stadium"),
        "football_games": _games(fb),
    }


def _basketball_fields(bb: dict) -> dict:
    return {
        "basketball_id": _team_id(bb.get("id")),
        "basketball_school": bb.get("school"),
        "basketball_arena": bb.get("arena"),
        "basketball_games": _games(bb),
        "basketball_capacity": int(bb["capacity"]) if _has_capacity(bb.get("capacity")) else None,
    }


def _counts(classified, not_enough, pro_rows, missing, unmatched) -> dict:
    labels = Counter(row["label"] for row in classified)
    return {
        "football_programs": len(classified) + len(not_enough) + len(pro_rows) + len(missing) + len(unmatched),
        "classified": len(classified),
        "football_school": labels[LABEL_FOOTBALL],
        "basketball_school": labels[LABEL_BASKETBALL],
        "both": labels[LABEL_BOTH],
        "no_clear_lean": labels[LABEL_NEUTRAL],
        "not_enough_games": len(not_enough),
        "pro_shared_stadium": len(pro_rows),
        "missing_capacity": len(missing),
        "unmatched": len(unmatched),
    }


def _conferences(classified: list[dict]) -> list[dict]:
    counts: Counter = Counter(row.get("conference") or "FBS Independents" for row in classified)
    names = sorted(counts, key=lambda name: conference_sort_index(name))
    return [{"name": name, "count": counts[name]} for name in names]


def _capacity_reason(has_football: bool, has_basketball: bool) -> str:
    if not has_football and not has_basketball:
        return REASON_NO_CAPACITY
    if not has_basketball:
        return REASON_NO_BASKETBALL_CAPACITY
    return REASON_NO_FOOTBALL_CAPACITY


def _games(row: dict) -> int:
    value = row.get("reported_home_games")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    if not math.isfinite(float(value)):
        return 0
    return max(0, int(value))


def _as_fill(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if not math.isfinite(number):
        return None
    return number


def _has_capacity(value) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    number = float(value)
    return math.isfinite(number) and number > 0


def _team_id(value) -> str | None:
    if value is None or isinstance(value, bool):
        return None
    text = str(value).strip()
    return text or None


def _school_key(row: dict) -> tuple:
    return ((row.get("school") or "").casefold(), row.get("football_id") or "")


def _fallback_label(season) -> str | None:
    if isinstance(season, bool) or not isinstance(season, int):
        return None
    return f"{season - 1}-{str(season)[-2:]}"


def _pairing_sentence(football_year, basketball_label) -> str:
    if basketball_label:
        return f"{football_year} football paired with {basketball_label} men's basketball."
    return f"{football_year} football paired with the men's basketball season that starts that fall."


def _early_sentence(basketball_label: str | None) -> str:
    label = basketball_label or "This"
    return (
        f"The {label} men's basketball season is still early, "
        "so these fills can move as more home games are played."
    )


def _thresholds() -> dict:
    return {
        "gap_points": GAP_POINTS,
        "both_min_fill": BOTH_MIN_FILL,
        "min_home_games": MIN_HOME_GAMES,
        "fill_cap": FILL_CAP,
    }


def _empty_payload(fb_year, bb_year, bb_label, omitted: str | None) -> dict:
    note = (
        "2020 is omitted as the COVID season. "
        "Football crowds from that year are not compared with basketball."
    )
    return {
        "football_season": fb_year,
        "basketball_season": bb_year,
        "basketball_label": bb_label,
        "pairing": _pairing_sentence(fb_year, bb_label),
        "early_season": False,
        "note": note if omitted == COVID_OMISSION else "",
        "omitted": omitted,
        "thresholds": _thresholds(),
        "rules": rules_text(),
        "counts": {
            "football_programs": 0,
            "classified": 0,
            "football_school": 0,
            "basketball_school": 0,
            "both": 0,
            "no_clear_lean": 0,
            "not_enough_games": 0,
            "pro_shared_stadium": 0,
            "missing_capacity": 0,
            "unmatched": 0,
        },
        "conferences": [],
        "schools": [],
        "not_enough_games": [],
        "pro_shared_stadiums": [],
        "missing_capacity": [],
        "unmatched": [],
    }


def _missing_football(year: int) -> str:
    return (
        f"No CFBD cache for {year}. Set CFBD_API_KEY and run "
        "python -m attendee_tracker.ingest. Attendance is not fabricated."
    )


def _missing_basketball(football_year: int, basketball_year: int) -> str:
    return (
        f"No ESPN basketball cache for {basketball_year}. "
        f"Football {football_year} is not compared without it. "
        "Attendance is not fabricated."
    )
