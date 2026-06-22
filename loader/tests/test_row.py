"""Unit tests for the loader's _row() ingest filter.

_row maps a Traccar position dict to an INSERT tuple, returning None to reject
a row at ingest. Importing loader pulls psycopg2/requests (present in the loader
container, not necessarily in a bare test venv), so the module import is guarded.
"""

import os
import sys

import pytest

pytest.importorskip("psycopg2")
pytest.importorskip("requests")

LOADER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if LOADER_DIR not in sys.path:
    sys.path.insert(0, LOADER_DIR)

from loader import _row  # noqa: E402


def _pos(**kw):
    base = {"id": 1, "latitude": 47.3779, "longitude": 8.5403, "fixTime": "2025-01-01T00:00:00Z"}
    base.update(kw)
    return base


def test_valid_row_kept():
    r = _row("srv", 1, _pos())
    assert r is not None
    # tuple order: server_id, id, deviceid, fixtime, lon, lat, ...
    assert r[4] == 8.5403 and r[5] == 47.3779


def test_null_island_rejected():
    assert _row("srv", 1, _pos(latitude=0, longitude=0)) is None
    assert _row("srv", 1, _pos(latitude=0.0, longitude=0.0)) is None


def test_zero_on_one_axis_kept():
    """Only (0,0) is the sentinel; a real fix on the equator or prime meridian stays."""
    assert _row("srv", 1, _pos(latitude=0, longitude=8.5403)) is not None
    assert _row("srv", 1, _pos(latitude=47.3779, longitude=0)) is not None


def test_missing_fields_rejected():
    assert _row("srv", 1, _pos(latitude=None)) is None
    assert _row("srv", 1, _pos(longitude=None)) is None
    assert _row("srv", 1, _pos(fixTime=None)) is None
