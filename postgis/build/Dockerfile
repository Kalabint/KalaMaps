# ---- Build Arguments ----
ARG POSTGRES_VERSION=17
ARG POSTGIS_VERSION=3.5

FROM postgis/postgis:${POSTGRES_VERSION}-${POSTGIS_VERSION}

# ---- Environment variables ----
ENV POSTGRES_DB=kalamaps_db \
    POSTGRES_USER=kalamaps_user

USER root

# Fix the "Release file expired" problem in some mirrors
RUN echo "Acquire::Check-Valid-Until \"false\";\nAcquire::Check-Date \"false\";" > /etc/apt/apt.conf.d/10no--check-valid-until

# add TimescaleDB repo and utilities
RUN apt-get update && \
    apt-get install -y --no-install-recommends wget gnupg lsb-release && \
    wget --quiet -O - https://packagecloud.io/timescale/timescaledb/gpgkey | \
      gpg --dearmor -o /usr/share/keyrings/timescaledb-archive-keyring.gpg && \
    echo "deb [signed-by=/usr/share/keyrings/timescaledb-archive-keyring.gpg] \
      https://packagecloud.io/timescale/timescaledb/debian/ \
      $(lsb_release -c -s) main" \
      > /etc/apt/sources.list.d/timescaledb.list

# install PostgreSQL 17 extensions
RUN apt-get update && apt-get install -y --no-install-recommends \
    postgresql-${PG_MAJOR}-postgis-3 \
    postgresql-${PG_MAJOR}-postgis-3-scripts \
    postgresql-${PG_MAJOR}-cron \
    postgresql-${PG_MAJOR}-h3 \
    timescaledb-2-postgresql-${PG_MAJOR} \
    libh3-dev \
    && rm -rf /var/lib/apt/lists/*

# build tdigest extension from source (no Debian package available)
RUN apt-get update && apt-get install -y --no-install-recommends \
    git build-essential postgresql-server-dev-${PG_MAJOR} \
    && git clone --depth 1 https://github.com/tvondra/tdigest.git /tmp/tdigest \
    && cd /tmp/tdigest && make && make install \
    && rm -rf /tmp/tdigest \
    && apt-get purge -y git build-essential postgresql-server-dev-${PG_MAJOR} \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

# Copy initialization scripts
COPY ./docker-entrypoint-initdb.d/ /docker-entrypoint-initdb.d/

# Default command kept from parent image
CMD ["docker-entrypoint.sh", "postgres"]
