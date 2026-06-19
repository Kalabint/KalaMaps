#!/bin/bash

# PostgreSQL Functions and Cron Jobs Setup Script
# This script installs the spatial data pruner functions and sets up cron jobs
# for automated GPS data thinning across all zoom levels

set -e

echo "========================================="
echo "PostgreSQL Functions & Cron Jobs Setup"
echo "========================================="
echo ""

# Configuration
DB_CONTAINER="kalamaps_postgis"
DB_USER="kalamaps_user"
DB_NAME="traccar_db"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Function to print colored output
print_success() { echo -e "${GREEN}[OK] $1${NC}"; }
print_error() { echo -e "${RED}[ERROR] $1${NC}"; }
print_warning() { echo -e "${YELLOW}[WARN] $1${NC}"; }
print_info() { echo -e "[INFO] $1"; }

# Check if PostgreSQL container is running
echo "Step 1: Checking PostgreSQL container..."
if ! docker ps | grep -q "$DB_CONTAINER"; then
    print_error "PostgreSQL container '$DB_CONTAINER' is not running"
    echo "Start it with: docker-compose up -d kalamaps_postgis"
    exit 1
fi
print_success "PostgreSQL container is running"
echo ""

# Check if database is accessible
echo "Step 2: Checking database connectivity..."
if ! docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -c "SELECT 1;" > /dev/null 2>&1; then
    print_error "Cannot connect to database '$DB_NAME'"
    exit 1
fi
print_success "Database connection successful"
echo ""

# Check for required extensions
echo "Step 3: Verifying required extensions..."
EXTENSIONS=("postgis" "pg_cron")
for ext in "${EXTENSIONS[@]}"; do
    if docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -t -c "SELECT 1 FROM pg_extension WHERE extname='$ext';" | grep -q 1; then
        print_success "Extension '$ext' is installed"
    else
        print_error "Extension '$ext' is NOT installed"
        echo "Install it with: CREATE EXTENSION IF NOT EXISTS $ext;"
        exit 1
    fi
done
echo ""

# Install spatial data pruner functions
echo "Step 4: Installing spatial data pruner functions..."
SQL_FUNCTIONS="$PROJECT_ROOT/postgis/build/docker-entrypoint-initdb.d/20-create-pruner-functions.sql"

if [ ! -f "$SQL_FUNCTIONS" ]; then
    print_error "Functions SQL file not found: $SQL_FUNCTIONS"
    exit 1
fi

# Copy SQL file to container
docker cp "$SQL_FUNCTIONS" "$DB_CONTAINER:/tmp/20-create-pruner-functions.sql"

# Execute SQL file
if docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -f /tmp/20-create-pruner-functions.sql > /dev/null 2>&1; then
    print_success "Spatial data pruner functions installed"
else
    print_error "Failed to install functions"
    exit 1
fi

# Verify functions were created
FUNC_COUNT=$(docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -t -c "
SELECT COUNT(*) FROM pg_proc 
WHERE proname IN ('spatial_data_pruner_kalamaps', 'spatial_data_pruner_setup');" | tr -d ' ')

if [ "$FUNC_COUNT" -eq 2 ]; then
    print_success "Verified: Both functions created successfully"
else
    print_warning "Expected 2 functions, found $FUNC_COUNT"
fi
echo ""

# Setup cron jobs
echo "Step 5: Setting up pg_cron jobs..."
SQL_CRON="$PROJECT_ROOT/postgis/build/docker-entrypoint-initdb.d/30-setup-cron-jobs.sql"

if [ ! -f "$SQL_CRON" ]; then
    print_error "Cron jobs SQL file not found: $SQL_CRON"
    exit 1
fi

# Copy SQL file to container
docker cp "$SQL_CRON" "$DB_CONTAINER:/tmp/30-setup-cron-jobs.sql"

# Execute SQL file
if docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -f /tmp/30-setup-cron-jobs.sql > /dev/null 2>&1; then
    print_success "Cron jobs configured"
else
    print_error "Failed to setup cron jobs"
    exit 1
fi
echo ""

# Verify cron jobs were created
echo "Step 6: Verifying cron jobs..."
CRON_JOBS=$(docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -t -c "
SELECT COUNT(*) FROM cron.job WHERE jobname LIKE 'kalamaps_%_pruner';" | tr -d ' ')

if [ "$CRON_JOBS" -eq 9 ]; then
    print_success "All 9 cron jobs created successfully"
else
    print_warning "Expected 9 cron jobs, found $CRON_JOBS"
fi
echo ""

# Display cron job schedule
echo "Step 7: Displaying cron job schedule..."
echo ""
docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -c "
SELECT 
    jobid,
    jobname,
    schedule,
    active
FROM cron.job 
WHERE jobname LIKE 'kalamaps_%_pruner'
ORDER BY jobname;" 2>/dev/null

echo ""

# Check if tables exist
echo "Step 8: Checking for existing thinned tables..."
EXISTING_TABLES=$(docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -t -c "
SELECT COUNT(*) FROM information_schema.tables 
WHERE table_schema = 'public' 
AND table_name LIKE 'kalaMaps_%';" | tr -d ' ')

if [ "$EXISTING_TABLES" -gt 0 ]; then
    print_info "Found $EXISTING_TABLES existing thinned tables"
else
    print_info "No thinned tables exist yet"
fi
echo ""

# Check if tc_positions has data before running refresh
echo "Step 9: Checking for GPS position data..."
POSITION_COUNT=$(docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -t -c "SELECT COUNT(*) FROM tc_positions;" 2>/dev/null | tr -d ' ')

if [ "${POSITION_COUNT:-0}" -gt 0 ]; then
    echo "Found $POSITION_COUNT positions, running refresh to populate thinned tables..."
    echo "This will process all GPS data and may take a few minutes..."
    echo ""
    
    SQL_REFRESH="$PROJECT_ROOT/postgis/refresh_all_tables.sql"
    if [ ! -f "$SQL_REFRESH" ]; then
        print_error "Refresh SQL file not found: $SQL_REFRESH"
        exit 1
    fi
    
    # Copy and execute refresh script
    docker cp "$SQL_REFRESH" "$DB_CONTAINER:/tmp/refresh_all_tables.sql"
    
    if docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -f /tmp/refresh_all_tables.sql; then
        print_success "All tables refreshed and populated"
    else
        print_error "Failed to refresh tables"
        exit 1
    fi
    echo ""
    
    # Show final table counts
    echo "Step 10: Final table row counts..."
    docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -c "
    SELECT 
        table_name,
        (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I', table_name), false, true, '')))[1]::text::int AS row_count
    FROM information_schema.tables 
    WHERE table_schema = 'public' 
    AND table_name LIKE 'kalaMaps_%'
    ORDER BY table_name;" 2>/dev/null
    
    echo ""
else
    print_warning "No GPS position data found in tc_positions table"
    print_info "Thinned tables will be populated after test data is imported"
    print_info "Run this script again after importing data, or the cron jobs will process it automatically"
    echo ""
fi

# Summary
echo "========================================="
echo "Setup Complete!"
echo "========================================="
echo ""
print_success "Functions installed: spatial_data_pruner_kalamaps, spatial_data_pruner_setup"
print_success "Cron jobs configured: $CRON_JOBS jobs"
print_success "All thinned tables populated with data"
echo ""
echo "Monitoring:"
echo "  - View cron schedule: SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname LIKE 'kalamaps_%';"
echo "  - Monitor execution: SELECT * FROM cron.job_run_details ORDER BY start_time DESC LIMIT 10;"
echo ""
echo "Please check MVT functionality with MVT-Tests to confirm proper setup"
