#!/bin/bash

# Basic Setup Tests Script
# Runs the essential setup scripts in the correct order for KalaMaps testing

set -e

echo "========================================="
echo "KalaMaps Basic Setup & Tests"
echo "========================================="
echo ""

# Check if jq is installed, install if missing
if ! command -v jq &> /dev/null; then
    echo "Installing jq..."
    sudo apt-get update && sudo apt-get install -y jq
fi

# Configuration
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Function to print colored output
print_success() { echo -e "${GREEN}[OK] $1${NC}"; }
print_error() { echo -e "${RED}[ERROR] $1${NC}"; }
print_warning() { echo -e "${YELLOW}[WARN] $1${NC}"; }
print_info() { echo -e "${BLUE}[INFO] $1${NC}"; }

# Function to check if script exists and is executable
check_script() {
    local script="$1"
    if [ ! -f "$script" ]; then
        print_error "Script not found: $script"
        return 1
    fi
    if [ ! -x "$script" ]; then
        print_info "Making script executable: $script"
        chmod +x "$script"
    fi
    return 0
}

# Function to run a setup script
run_script() {
    local script="$1"
    local description="$2"
    
    echo ""
    echo "========================================="
    print_info "Running: $description"
    echo "Script: $(basename $script)"
    echo "========================================="
    
    if check_script "$script"; then
        if "$script"; then
            print_success "$description completed successfully"
            return 0
        else
            print_error "$description failed"
            return 1
        fi
    else
        return 1
    fi
}

# Step 1: PostgreSQL Functions and Cron Jobs Setup
echo ""
echo "Step 1/4: Database Setup"
run_script "$SCRIPT_DIR/setup_pg_functions_and_cron.sh" "PostgreSQL Functions & Cron Jobs Setup" || {
    print_error "Database setup failed. Cannot continue."
    exit 1
}

# Step 2: Test Users and Devices Setup
echo ""
echo "Step 2/4: Test Data Setup"
run_script "$SCRIPT_DIR/setup_test_users.sh" "Test Users & Devices Setup" || {
    print_warning "Test setup failed, but continuing with verification tests..."
}

# Step 2.5: Refresh MVT tables after data import
echo ""
echo "Step 2.5/4: Refreshing MVT Tables"
print_info "Running spatial pruner to populate thinned tables..."
DB_CONTAINER="kalamaps_postgis"
DB_USER="kalamaps_user"
DB_NAME="traccar_db"
PROJECT_ROOT="$SCRIPT_DIR/../../.."

SQL_REFRESH="$PROJECT_ROOT/postgis/refresh_all_tables.sql"
if [ -f "$SQL_REFRESH" ]; then
    docker cp "$SQL_REFRESH" "$DB_CONTAINER:/tmp/refresh_all_tables.sql"
    if docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -f /tmp/refresh_all_tables.sql; then
        echo ""
        print_success "MVT tables refreshed successfully"
        
        # Show table counts
        TOTAL_ROWS=$(docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -t -c "
        SELECT SUM((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I', table_name), false, true, '')))[1]::text::int)
        FROM information_schema.tables 
        WHERE table_schema = 'public' AND table_name LIKE 'kalaMaps_%';" 2>/dev/null | tr -d ' ')
        print_info "Total rows in MVT tables: ${TOTAL_ROWS:-0}"
    else
        print_warning "Failed to refresh MVT tables"
    fi
else
    print_warning "Refresh script not found, skipping MVT table refresh"
fi
echo ""

# Step 3: Basic MVT Data Verification
echo ""
echo "Step 3/4: Data Verification"
run_script "$SCRIPT_DIR/test_mvt_data_simple.sh" "MVT Data Verification" || {
    print_warning "MVT verification failed"
}

# Step 4: OIDC Authentication Testing
echo ""
echo "Step 4/4: OIDC Testing"
run_script "$SCRIPT_DIR/test_oidc_flow.sh" "OIDC Authentication Flow Testing" || {
    print_warning "OIDC flow testing failed"
}

# Summary
echo ""
echo "========================================="
echo "Setup Complete!"
echo "========================================="

# Check services status
echo ""
print_info "Checking service status..."
if docker ps | grep -q "kalamaps_webservice.*healthy"; then
    print_success "KalaMaps webservice is healthy"
else
    print_warning "KalaMaps webservice may still be starting..."
fi

if docker ps | grep -q "kalamaps_traccar_server"; then
    print_success "Traccar server is running"
else
    print_error "Traccar server is not running"
fi

if docker ps --format "{{.Names}} {{.Status}}" | grep -q "kalamaps_postgis.*healthy"; then
    print_success "PostgreSQL database is healthy"
else
    print_error "PostgreSQL database is not healthy"
fi

# Read URLs from .env for display
ENV_FILE="$SCRIPT_DIR/../../../.env"
if [ -f "$ENV_FILE" ]; then
    set -a
    source "$ENV_FILE"
    set +a
    DISPLAY_KALAMAPS_URL="$(echo "${OIDC_REDIRECT_URI:-http://localhost:27155/auth/callback}" | sed 's|/auth/callback||')"
    DISPLAY_TRACCAR_URL="${OIDC_ISSUER_URL:-http://localhost:27889}"
else
    DISPLAY_KALAMAPS_URL="http://localhost:27155"
    DISPLAY_TRACCAR_URL="http://localhost:27889"
fi

echo ""
print_info "Access URLs:"
echo "  - KalaMaps Application: $DISPLAY_KALAMAPS_URL"
echo "  - Traccar Server: $DISPLAY_TRACCAR_URL"
echo ""
print_info "Test Credentials:"
source "$SCRIPT_DIR/lib_test_users.sh"
echo "  - Username: ${_HAMMER_EMAIL}"
echo "  - Password: ${_HAMMER_PASSWORD}"
echo ""
print_info "Next steps:"
echo "  1. Address any issues found during testing"
echo "  2. Access the application at $DISPLAY_KALAMAPS_URL"
echo "  3. Run additional test scripts if needed:"
echo "     - test_oidc_security.sh (comprehensive OIDC security testing)"
echo "     - test_mvt_data_final.sh (comprehensive MVT testing)"
echo "     - test_mvt_filtering.sh (MVT filtering tests)"
echo ""

echo "[OK] Basic setup completed successfully!"
