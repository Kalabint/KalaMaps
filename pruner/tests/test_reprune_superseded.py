"""pruner.reprune jobs the loader queued before the archive check existed complete without
work: verify_archive finds those rows itself (a gap holding more rows than its bead claims)."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pruner  # noqa: E402


def test_a_queued_reprune_completes_without_pruning(monkeypatch):
    called = []
    monkeypatch.setattr(pruner, "prune_band", lambda *a, **k: called.append(a))
    status, result = pruner.run_reprune(None, 1, {"server_id": "s", "device_id": 1}, [], 0.0)
    assert status == "done" and result["kept"] == 0
    assert called == []
