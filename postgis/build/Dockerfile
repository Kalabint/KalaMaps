# ---- Build Arguments ----
ARG POSTGRES_VERSION=14
ARG POSTGIS_VERSION=3.5
ARG MOBILITYDB_VERSION=1.2.0

###############################################
# Stage 1 : Builder – compile MobilityDB      #
###############################################
FROM postgis/postgis:${POSTGRES_VERSION}-${POSTGIS_VERSION} AS builder

# Re-declare build args inside this stage
ARG MOBILITYDB_VERSION

LABEL maintainer="MobilityDB Project - https://github.com/MobilityDB/MobilityDB"

WORKDIR /usr/local/src/MobilityDB

# Install build-time dependencies
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential \
        cmake \
        git \
        g++ \
        wget \
        autoconf \
        autotools-dev \
        libgeos-dev \
        libproj-dev \
        libjson-c-dev \
        libgsl-dev \
        libpq-dev \
        libh3-1 \
        protobuf-c-compiler \
        xsltproc \
        postgresql-server-dev-${PG_MAJOR} \
    && rm -rf /var/lib/apt/lists/*

# --- Obtain MobilityDB source ---
# If the Docker build context already contains the source, use it; otherwise download the release tarball.
COPY . .
RUN test -f CMakeLists.txt || ( \
wget -O MobilityDB.tar.gz \
"https://github.com/MobilityDB/MobilityDB/archive/refs/tags/v${MOBILITYDB_VERSION}.tar.gz" \
&& tar --extract --file MobilityDB.tar.gz --strip-components 1 \
&& rm MobilityDB.tar.gz )

# --- Build MobilityDB ---
RUN mkdir -p build && cd build && \
    cmake -DCMAKE_BUILD_TYPE=Release -DNPOINT=on -DCBUFFER=on -DPOSE=on .. && \
    make -j$(nproc) && \
    make install

# Prepare the init script so we can copy it later
# (falls back silently if the script lives at repo root)
RUN if [ -f docker/initdb-mobilitydb.sh ]; then cp docker/initdb-mobilitydb.sh /tmp/11_mobilitydb.sh ; else cp initdb-mobilitydb.sh /tmp/11_mobilitydb.sh ; fi

###############################################
# Stage 2 : Runtime – lean PostGIS + Mobility #
###############################################
FROM postgis/postgis:${POSTGRES_VERSION}-${POSTGIS_VERSION}

# ---- Environment variables ----
ENV POSTGRES_DB=traccar_db \
    POSTGRES_USER=traccar_user \
    POSTGRES_PASSWORD=your_secure_password_here \
    TRACKINTEL_DB=trackintel_db \
    TRACKINTEL_USER=trackintel_user \
    TRACKINTEL_PASSWORD=your_secure_password_here

# Fix the "Release file expired" problem in some mirrors
RUN echo "Acquire::Check-Valid-Until \"false\";\nAcquire::Check-Date \"false\";" > /etc/apt/apt.conf.d/10no--check-valid-until

# ---- Runtime dependencies ----
RUN apt-get update && apt-get install -y --no-install-recommends \
        libproj-dev \
        libjson-c-dev \
        libgsl-dev \
        libgslcblas0 \
        libgeos-dev \
        libh3-1 \
        postgresql-${PG_MAJOR}-h3 \
        postgresql-${PG_MAJOR}-postgis-3 \
        postgresql-${PG_MAJOR}-postgis-3-scripts \
        postgresql-${PG_MAJOR}-cron \
    && rm -rf /var/lib/apt/lists/*

# ---- Copy MobilityDB artefacts from builder stage ----
COPY --from=builder /usr/share/postgresql/${PG_MAJOR}/extension/mobilitydb* /usr/share/postgresql/${PG_MAJOR}/extension/
COPY --from=builder /usr/lib/postgresql/${PG_MAJOR}/lib/libMobilityDB* /usr/lib/postgresql/${PG_MAJOR}/lib/

# ---- Initialise database with MobilityDB ----
COPY --from=builder /tmp/11_mobilitydb.sh /docker-entrypoint-initdb.d/11_mobilitydb.sh
RUN chmod +x /docker-entrypoint-initdb.d/11_mobilitydb.sh

# Default command kept from parent image
CMD ["docker-entrypoint.sh", "postgres"]
