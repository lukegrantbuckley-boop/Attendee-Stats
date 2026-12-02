"""Men's basketball NIL, revenue, and valuation from a committed file.

Dollars are the sourced figures in ``data/valuations/basketball_mbb.json``.
This module sorts that file and chooses which NIL column to show.

A CBS Sports range is shown as a range. The RosterIndex modeled budget is
shown only when that range is missing, and it stays labeled as a model.
A missing WSJ valuation stays missing. Nothing here fills a gap.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from attendee_tracker.config import ROOT

VALUATIONS_PATH = ROOT / "data" / "valuations" / "basketball_mbb.json"
SORTS = ("valuation", "nil", "revenue")
SOURCE_KEYS = ("valuation", "nil_cbs", "nil_modeled", "revenue")
_RANGE_RE = re.compile(r"^(\d+)-(\d+)M$")


class BasketballValuationsError(Exception):
    def __init__(self, code: str, message: str, status: int = 500):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def list_basketball_valuations(sort: str = "valuation", path: Path | None = None) -> dict:
    key = (sort or "valuation").strip().casefold()
    if key not in SORTS:
        raise BasketballValuationsError(
            "bad_sort",
            "Sort must be valuation, nil, or revenue.",
            400,
        )
    raw = _load(path or VALUATIONS_PATH)
    schools = [_present(row, raw["sources"]) for row in raw["schools"]]
    _assign_valuation_ranks(schools)
    schools.sort(key=_sort_key(key))
    return {
        "sort": key,
        "count": len(schools),
        "scope": raw.get("scope"),
        "valuation_metric": raw.get("valuation_metric"),
        "nil_metric": raw.get("nil_metric"),
        "revenue_metric": raw.get("revenue_metric"),
        "sources": _public_sources(raw["sources"]),
        "counts": _counts(schools),
        "schools": schools,
    }


def _load(path: Path) -> dict:
    if not path.is_file():
        raise BasketballValuationsError(
            "no_valuations",
            "No committed basketball valuations file. Values were not fabricated.",
            404,
        )
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise BasketballValuationsError(
            "bad_valuations",
            "The basketball valuations file could not be read. Values were not fabricated.",
            500,
        ) from exc
    if not isinstance(payload, dict):
        raise BasketballValuationsError(
            "bad_valuations",
            "The basketball valuations file has no school list. Values were not fabricated.",
            500,
        )
    schools = payload.get("schools")
    sources = payload.get("sources")
    if not isinstance(schools, list) or not schools or not all(isinstance(row, dict) for row in schools):
        raise BasketballValuationsError(
            "bad_valuations",
            "The basketball valuations file has no school list. Values were not fabricated.",
            500,
        )
    if not isinstance(sources, dict) or any(key not in sources for key in SOURCE_KEYS):
        raise BasketballValuationsError(
            "bad_valuations",
            "The basketball valuations file is missing a source. Values were not fabricated.",
            500,
        )
    names = [str(row.get("school") or "") for row in schools]
    if any(not name for name in names) or len(set(names)) != len(names):
        raise BasketballValuationsError(
            "bad_valuations",
            "The basketball valuations file has a missing or repeated school. Values were not fabricated.",
            500,
        )
    return payload


def _public_sources(sources: dict) -> dict:
    public = {}
    for key in SOURCE_KEYS:
        entry = sources.get(key)
        if not isinstance(entry, dict) or not entry.get("publisher") or not entry.get("url"):
            raise BasketballValuationsError(
                "bad_valuations",
                "The basketball valuations file is missing a source. Values were not fabricated.",
                500,
            )
        public[key] = {
            "publisher": entry.get("publisher"),
            "url": entry.get("url"),
            "note": entry.get("note"),
            "year": entry.get("year"),
            "season": entry.get("season"),
            "fiscal_year": entry.get("fiscal_year"),
        }
    return public


def _present(row: dict, sources: dict) -> dict:
    school = str(row.get("school") or "").strip()
    revenue = _dollars(row.get("revenue_usd"), school, "revenue")
    expense = _dollars(row.get("expense_usd"), school, "expenses")
    if revenue is None or expense is None:
        raise BasketballValuationsError(
            "bad_valuations",
            f"{school} is missing EADA revenue or expenses. Values were not fabricated.",
            500,
        )
    equals = row.get("revenue_equals_expenses")
    if not isinstance(equals, bool) or equals != (revenue == expense):
        raise BasketballValuationsError(
            "bad_valuations",
            f"{school} has an EADA revenue flag that does not match the dollars. Values were not fabricated.",
            500,
        )
    valuation = _optional_dollars(row.get("valuation_usd"), school, "valuation")
    cbs = row.get("cbs_range")
    if cbs is not None and not isinstance(cbs, str):
        raise BasketballValuationsError(
            "bad_valuations",
            f"{school} has a CBS range that could not be read. Values were not fabricated.",
            500,
        )
    cbs_label = cbs.strip() if isinstance(cbs, str) else ""
    modeled = _optional_dollars(row.get("rosterindex_modeled_budget_usd"), school, "modeled NIL")
    if cbs_label:
        low, high = _range_bounds(cbs_label, school)
        nil = {
            "nil_kind": "cbs_range",
            "nil_is_modeled": False,
            "cbs_range": cbs_label,
            "nil_range_low_usd": low,
            "nil_range_high_usd": high,
            "nil_budget_usd": None,
            "nil_source": _source_ref(sources, "nil_cbs"),
        }
    else:
        if modeled is None:
            raise BasketballValuationsError(
                "bad_valuations",
                f"{school} has no CBS range and no RosterIndex budget. Values were not fabricated.",
                500,
            )
        nil = {
            "nil_kind": "rosterindex_modeled",
            "nil_is_modeled": True,
            "cbs_range": None,
            "nil_range_low_usd": None,
            "nil_range_high_usd": None,
            "nil_budget_usd": modeled,
            "nil_source": _source_ref(sources, "nil_modeled"),
        }
    return {
        "school": school,
        "conference": _text(row.get("conference")),
        "tier": _text(row.get("tier")),
        "slug": _text(row.get("slug")),
        "abbreviation": _text(row.get("abbreviation")),
        "color": _text(row.get("color")),
        "logo": _text(row.get("logo")),
        "valuation_usd": valuation,
        "valuation_rank": None,
        "revenue_usd": revenue,
        "revenue_equals_expenses": equals,
        **nil,
    }


def _source_ref(sources: dict, key: str) -> dict:
    entry = sources[key]
    return {
        "publisher": entry.get("publisher"),
        "url": entry.get("url"),
    }


def _assign_valuation_ranks(schools: list[dict]) -> None:
    """Rank only programs with a published value. Ties share a rank. Blanks stay blank."""
    rank = 0
    seen = 0
    last = None
    for row in sorted(schools, key=_valuation_sort_key):
        value = row.get("valuation_usd")
        if value is None:
            row["valuation_rank"] = None
            continue
        seen += 1
        if value != last:
            rank = seen
            last = value
        row["valuation_rank"] = rank


def _counts(schools: list[dict]) -> dict:
    valued = sum(1 for row in schools if row.get("valuation_usd") is not None)
    modeled = sum(1 for row in schools if row.get("nil_is_modeled"))
    return {
        "schools": len(schools),
        "nil_cbs": sum(1 for row in schools if row.get("nil_kind") == "cbs_range"),
        "nil_modeled": modeled,
        "valuation": valued,
        "valuation_missing": len(schools) - valued,
        "revenue": sum(1 for row in schools if row.get("revenue_usd") is not None),
        "revenue_equals_expenses": sum(1 for row in schools if row.get("revenue_equals_expenses")),
    }


def _sort_key(sort: str):
    if sort == "nil":
        return _nil_sort_key
    if sort == "revenue":
        return _revenue_sort_key
    return _valuation_sort_key


def _school_name(row: dict) -> str:
    return str(row.get("school") or "").casefold()


def _valuation_sort_key(row: dict) -> tuple:
    value = row.get("valuation_usd")
    missing = value is None
    return (
        1 if missing else 0,
        -(value if isinstance(value, int) else 0),
        _school_name(row),
    )


def _nil_sort_key(row: dict) -> tuple:
    if row.get("nil_kind") == "cbs_range":
        low = row.get("nil_range_low_usd")
        high = row.get("nil_range_high_usd")
    else:
        low = row.get("nil_budget_usd")
        high = low
    missing = not isinstance(low, int)
    return (
        1 if missing else 0,
        -(low if isinstance(low, int) else 0),
        -(high if isinstance(high, int) else 0),
        _school_name(row),
    )


def _revenue_sort_key(row: dict) -> tuple:
    value = row.get("revenue_usd")
    missing = not isinstance(value, int)
    return (
        1 if missing else 0,
        -(value if isinstance(value, int) else 0),
        _school_name(row),
    )


def _text(value) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    return text or None


def _dollars(value, school: str, label: str) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise BasketballValuationsError(
            "bad_valuations",
            f"{school} has a {label} figure that is not a whole dollar amount. Values were not fabricated.",
            500,
        )
    return value


def _optional_dollars(value, school: str, label: str) -> int | None:
    if value is None:
        return None
    return _dollars(value, school, label)


def _range_bounds(label: str, school: str) -> tuple[int, int]:
    match = _RANGE_RE.fullmatch(label)
    if not match:
        raise BasketballValuationsError(
            "bad_valuations",
            f"{school} has a CBS range that could not be read. Values were not fabricated.",
            500,
        )
    low = int(match.group(1)) * 1_000_000
    high = int(match.group(2)) * 1_000_000
    if high < low:
        raise BasketballValuationsError(
            "bad_valuations",
            f"{school} has a CBS range that could not be read. Values were not fabricated.",
            500,
        )
    return low, high
