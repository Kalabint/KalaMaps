# ---- Build Arguments ----
ARG POSTGRES_VERSION=17
ARG POSTGIS_VERSION=3.5

###############################################
# Stage 1 : Builder – compile MobilityDB      #
###############################################
FROM postgis/postgis:${POSTGRES_VERSION}-${POSTGIS_VERSION}

# ---- Environment variables ----
ENV POSTGRES_DB=traccar_db \
    POSTGRES_USER=traccar_user \
    POSTGRES_PASSWORD=your_secure_password_here \
    TRACKINTEL_DB=trackintel_db \
    TRACKINTEL_USER=trackintel_user \
    TRACKINTEL_PASSWORD=your_secure_password_here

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

# Default command kept from parent image
CMD ["docker-entrypoint.sh", "postgres"]
