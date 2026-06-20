import os
from contextlib import contextmanager

import psycopg2
import psycopg2.pool

DB_CONFIG = {
    'dbname':   os.environ.get('POSTGRES_DB',       'kalamaps_db'),
    'user':     os.environ.get('POSTGRES_USER',     'kalamaps_user'),
    'password': os.environ.get('POSTGRES_PASSWORD', 'kalaMaps'),
    'host':     os.environ.get('POSTGRES_HOST',     'kalamaps_postgis'),
    'port':     int(os.environ.get('POSTGRES_PORT', '5432')),
}

_pool = psycopg2.pool.ThreadedConnectionPool(1, 20, **DB_CONFIG)


@contextmanager
def get_conn():
    conn = _pool.getconn()
    try:
        yield conn
    finally:
        _pool.putconn(conn)
