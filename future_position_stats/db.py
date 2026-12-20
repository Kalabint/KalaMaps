import os
from contextlib import contextmanager

import psycopg2
import psycopg2.pool

DB_CONFIG = {
    "dbname": os.environ.get("POSTGRES_DB", "kalamaps_db"),
    "user": os.environ.get("POSTGRES_USER", "kalamaps_user"),
    "password": os.environ.get("POSTGRES_PASSWORD", "change_me_db_password"),
    "host": os.environ.get("POSTGRES_HOST", "kalamaps_postgis"),
    "port": int(os.environ.get("POSTGRES_PORT", "5432")),
}

POOL_MAX = 20

# Below gunicorn's 30 s worker timeout (start.sh): gunicorn kills the worker, not the query, and
# PostgreSQL finishes a query whose client is gone. Without this limit abandoned queries pile up.
STATEMENT_TIMEOUT_MS = int(os.environ.get("FUPOSTA_STATEMENT_TIMEOUT_MS", 25000))

_pool = psycopg2.pool.ThreadedConnectionPool(
    1, POOL_MAX, options=f"-c statement_timeout={STATEMENT_TIMEOUT_MS}", **DB_CONFIG
)


def _checkout():
    # Pooled connections go stale when the DB restarts under the running
    # service; served as-is they 500 every request until the container is
    # restarted. Probe each checkout and replace the dead ones (putconn
    # close=True frees the slot, getconn then mints a fresh connection).
    for _ in range(POOL_MAX):
        conn = _pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
            conn.rollback()  # the probe's tx must not leak into the handler
            return conn
        except psycopg2.OperationalError:
            _pool.putconn(conn, close=True)
    # Every slot produced a dead connection: surface the failure to the caller
    # (a genuinely down DB raises OperationalError out of getconn itself).
    return _pool.getconn()


@contextmanager
def get_conn():
    conn = _checkout()
    close = False
    try:
        yield conn
    except psycopg2.OperationalError:
        close = True  # died mid-query: don't return the corpse to the pool
        raise
    finally:
        _pool.putconn(conn, close=close)
