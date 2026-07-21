"""Unit tests for the gap-repair futile guard (pruner.next_futile_memo) and the
compare-and-set state writers (save_gap_scanned_id / save_gap_futile).

Pins the self-DOS fix so it cannot regress. In that case prune_gaps'
delta scan flagged the current 14-day band; every repair pass re-pruned ~69k keeps to
IDENTICAL output, the flag never cleared, and because "gaps remain" blocks the cursor the
identical scan re-ran forever — 30 manual passes, ~2M keep-writes, zero net change. The
CLASS is the problem (three false-hole modes seen: band-tolerance, bead-phase, live-edge
stub), so the guard is structural: at most ONE repair attempt per (band, despiked-frontier)
pair, and an all-futile pass advances the cursor exactly like a hole-free one.

next_futile_memo is the pure decision core (the futile bookkeeping the repair loop feeds
with live scan/fingerprint facts); it is decision-table tested here. The save_* writers are
exercised with a recording fake cursor to pin their compare-and-set predicates.
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pruner  # noqa: E402

nfm = pruner.next_futile_memo


# ---- next_futile_memo: the (band, despiked-frontier) decision table -------------------


def test_futile_band_is_skipped_and_carried_at_the_same_did():
    # Proven futile at did 5, still flagged, nothing new despiked: the repair loop skips it
    # (never re-prunes), it carries forward, and the pass is all-parked -> cursor may advance.
    memo, all_parked = nfm({"100": 5}, flagged={"100"}, futile_now=set(), did=5)
    assert memo == {"100": 5}
    assert all_parked is True


def test_futile_band_is_retried_at_a_higher_did():
    # did advanced to 7 (new rows touched the band): the carried entry no longer matches, so
    # the band is owed exactly one FRESH attempt. Until that attempt proves futile it is NOT
    # parked, so the pass must not advance on its behalf (a real repair might be due).
    memo, all_parked = nfm({"100": 5}, flagged={"100"}, futile_now=set(), did=7)
    assert memo == {}
    assert all_parked is False


def test_retried_band_that_proves_futile_again_is_reparked_at_the_new_did():
    # The fresh attempt at did 7 still produced identical output (futile_now) -> re-park at 7.
    memo, all_parked = nfm({"100": 5}, flagged={"100"}, futile_now={"100"}, did=7)
    assert memo == {"100": 7}
    assert all_parked is True


def test_memo_drops_bands_that_stopped_flagging():
    # 200 no longer appears in the scan -> it resolved (new data lifted it) -> drop it, keep
    # only the still-flagged futile band. Bounded size, no stale growth.
    memo, all_parked = nfm({"100": 5, "200": 5}, flagged={"100"}, futile_now=set(), did=5)
    assert memo == {"100": 5}
    assert all_parked is True


def test_any_non_futile_flagged_band_blocks_the_advance():
    # 100 is parked-futile, but 200 is flagged and NOT futile (a real hole draining, or owed a
    # fresh attempt). One such band => not all-parked => re-dispatch, exactly as before.
    memo, all_parked = nfm({"100": 5}, flagged={"100", "200"}, futile_now=set(), did=5)
    assert memo == {"100": 5}
    assert all_parked is False


def test_freshly_proven_futile_band_with_no_prior_memo_is_parked():
    memo, all_parked = nfm({}, flagged={"300"}, futile_now={"300"}, did=9)
    assert memo == {"300": 9}
    assert all_parked is True


def test_freshly_proven_futile_stamps_current_did_over_a_stale_entry():
    # futile_now wins regardless of the stale prev value; the parked did is always the current one.
    memo, all_parked = nfm({"100": 3}, flagged={"100"}, futile_now={"100"}, did=8)
    assert memo == {"100": 8}
    assert all_parked is True


def test_empty_flagged_is_not_all_parked():
    # No gaps at all is the hole-free path's business, not the parked path's: it must not claim
    # the all-parked advance (which logs a warning and is meant for genuinely-parked bands).
    memo, all_parked = nfm({}, flagged=set(), futile_now=set(), did=9)
    assert memo == {}
    assert all_parked is False


def test_mixed_pass_carries_futile_and_drops_repaired():
    # 100 skipped-futile (carried), 200 repaired-with-change (not in futile_now, not carried).
    memo, all_parked = nfm({"100": 5}, flagged={"100", "200"}, futile_now=set(), did=5)
    assert memo == {"100": 5}
    assert all_parked is False


# ---- save_gap_scanned_id / save_gap_futile: compare-and-set predicates ----------------


class _RecordingCursor:
    def __init__(self, store):
        self.store = store

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self.store.append((sql, params))

    def fetchone(self):
        return None


class _RecordingKm:
    def __init__(self):
        self.calls = []

    def cursor(self):
        return _RecordingCursor(self.calls)

    def commit(self):
        pass


def test_save_gap_scanned_id_seed_predicate_is_key_absent():
    # since_id None = seed (no cursor key yet): the CAS predicate must be "key still absent" so
    # the seed only lands while nothing else has claimed the cursor.
    km = _RecordingKm()
    pruner.save_gap_scanned_id(km, "srv", 1, 42, None)
    sql, params = km.calls[-1]
    assert "state->>'gap_scanned_id' IS NULL" in sql
    assert params == (42, "srv", 1)


def test_save_gap_scanned_id_delta_is_compare_and_set_on_loaded_since():
    # A concurrent pass or an operator reset that moved the cursor off `since` invalidates this
    # write instead of clobbering it back to the frozen value.
    km = _RecordingKm()
    pruner.save_gap_scanned_id(km, "srv", 1, 99, 42)
    sql, params = km.calls[-1]
    assert "coalesce(state->>'gap_scanned_id', '') = %s" in sql
    assert params == (99, "srv", 1, "42")  # loaded since passed as TEXT for the jsonb ->> compare


def test_save_gap_futile_writes_memo_json_under_the_same_cas():
    km = _RecordingKm()
    pruner.save_gap_futile(km, "srv", 1, {"100": 5}, 42)
    sql, params = km.calls[-1]
    assert "'{gap_futile}'" in sql
    assert "coalesce(state->>'gap_scanned_id', '') = %s" in sql
    assert params[0] == json.dumps({"100": 5})
    assert params[1:] == ("srv", 1, "42")
