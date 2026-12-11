"""Route-analysis fold reads km_pruned directly, so it must apply the same consent
filter as the h3 ingestor (ingestor.sql: km_devices JOIN ... h3_enabled AND NOT
disabled). Text-level check: needs no database."""

import os
import re
import sys
import types

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# db.py's pool connects at import; this test needs no database.
sys.modules.setdefault("db", types.SimpleNamespace(get_conn=None))
from bp_route_stats import SQL_FOLD  # noqa: E402


def _norm(sql):
    return re.sub(r"\s+", " ", sql)


def test_fold_joins_consented_devices_only():
    sql = _norm(SQL_FOLD)
    m = re.search(
        r"JOIN km_devices d ON d\.server_id = p\.server_id AND d\.device_id = p\.deviceid "
        r"AND d\.h3_enabled AND NOT d\.disabled",
        sql,
    )
    assert m, "SQL_FOLD must join km_devices with the ingestor's consent filter"
    assert m.start() > sql.index("JOIN km_pruned p"), "consent join follows the km_pruned join"
    assert m.start() < sql.index("WHERE"), "consent join precedes the WHERE clause"
