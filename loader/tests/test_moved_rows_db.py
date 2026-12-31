"""Rows moved in time, judged already (a simulated device's, webservice demoRing.ts): the
loader still takes their device up and publishes the frontier the pruner stops at.

Runs only against a throwaway database (KM_TEST_THROWAWAY_DB=1 and an existing KM_DB=kmi_...).
Times and places are invented."""

import os
import sys
from datetime import datetime

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

if os.environ.get("KM_TEST_THROWAWAY_DB") != "1" or not os.environ.get("KM_DB", "").startswith(
    "kmi_"
):
    pytest.skip("needs a throwaway database", allow_module_level=True)

import loader  # noqa: E402

SID, DEV = "moved", 1


def test_judged_rows_past_the_frontier_are_work_until_it_is_published():
    km = loader.connect()
    loader.bootstrap(km)

    def run(sql, *args):
        with km.cursor() as cur:
            cur.execute(sql, args)
        km.commit()

    def clear():
        for table in ("km_positions", "km_loader_state"):
            run(f"DELETE FROM {table} WHERE server_id = %s", SID)

    def row(i, at):
        run(
            "INSERT INTO km_positions (server_id, id, deviceid, fixtime, lon, lat, is_spike) "
            "VALUES (%s, %s, %s, %s, 8, 47, false)",
            SID,
            i,
            DEV,
            at,
        )

    clear()
    try:
        row(1, datetime(2026, 3, 2, 12))
        # without a state row nothing is published yet, so nothing lags behind
        assert not loader.has_pending(km, SID, DEV)
        loader.update_despiked_frontier(km, SID, DEV)
        assert not loader.has_pending(km, SID, DEV)
        row(2, datetime(2026, 3, 2, 13))
        assert loader.has_pending(km, SID, DEV)
        loader.update_despiked_frontier(km, SID, DEV)
        assert not loader.has_pending(km, SID, DEV)
    finally:
        clear()
        km.close()
