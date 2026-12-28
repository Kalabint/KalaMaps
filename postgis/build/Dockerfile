# ---- Build Arguments ----
ARG POSTGRES_VERSION=17
ARG POSTGIS_VERSION=3.6

FROM postgis/postgis:${POSTGRES_VERSION}-${POSTGIS_VERSION}

# ---- Environment variables ----
ENV POSTGRES_DB=kalamaps_db \
    POSTGRES_USER=kalamaps_user

USER root

# Fix the "Release file expired" problem in some mirrors
RUN echo "Acquire::Check-Valid-Until \"false\";\nAcquire::Check-Date \"false\";" > /etc/apt/apt.conf.d/10no--check-valid-until

# install PostgreSQL 17 extensions (postgis + h3; tdigest is built from source below)
RUN apt-get update && apt-get install -y --no-install-recommends \
    postgresql-${PG_MAJOR}-postgis-3 \
    postgresql-${PG_MAJOR}-postgis-3-scripts \
    postgresql-${PG_MAJOR}-h3 \
    libh3-dev \
    && rm -rf /var/lib/apt/lists/*

# build tdigest extension from source (no Debian package available), at a fixed
# commit so two builds of this image give the same extension. Then once more with
# tdigest-packed.patch, as extension version 2.0.0-dev-packed with a library of its own;
# the first one stays for databases that have not been updated to that version.
# A later TDIGEST_REF needs the patch redone, and an update script that starts at
# 2.0.0-dev-packed: databases are at that version.
COPY ./tdigest-packed.patch /tmp/
ARG TDIGEST_REF=a3ea7ac17902f3c8e6fa1052d1850a58b621b34b
RUN apt-get update && apt-get install -y --no-install-recommends \
    git build-essential postgresql-server-dev-${PG_MAJOR} \
    && git init -q /tmp/tdigest && cd /tmp/tdigest \
    && git fetch -q --depth 1 https://github.com/tvondra/tdigest.git ${TDIGEST_REF} \
    && git checkout -q FETCH_HEAD \
    && make && make install \
    && git apply /tmp/tdigest-packed.patch && make clean && make && make install \
    && cd / && rm -rf /tmp/tdigest /tmp/tdigest-packed.patch \
    && apt-get purge -y git build-essential postgresql-server-dev-${PG_MAJOR} \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

# Copy initialization scripts
COPY ./docker-entrypoint-initdb.d/ /docker-entrypoint-initdb.d/

# Default command kept from parent image
CMD ["docker-entrypoint.sh", "postgres"]
