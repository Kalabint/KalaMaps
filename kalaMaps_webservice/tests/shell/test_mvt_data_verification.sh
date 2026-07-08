#!/bin/bash

# MVT Data Verification Test
# Tests that MVT endpoint returns actual data from the thinned tables

set -e

echo "=== MVT Data Verification Test ==="
echo ""

# Source the test user library
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/lib_test_users.sh"

# Read configuration from .env file
ENV_FILE="$SCRIPT_DIR/../../../.env"
if [ -f "$ENV_FILE" ]; then
    set -a
    source "$ENV_FILE"
    set +a
    BASE_URL="$(echo "${OIDC_REDIRECT_URI:-http://localhost:27155/auth/callback}" | sed 's|/auth/callback||')"
    TRACCAR_URL="${OIDC_ISSUER_URL:-http://localhost:27889}"
else
    BASE_URL="http://localhost:27155"
    TRACCAR_URL="http://localhost:27889"
fi

# Read callback URL from .env file (must match OIDC_REDIRECT_URI)
ENV_FILE="$SCRIPT_DIR/../../.env"
if [ -f "$ENV_FILE" ]; then
    CALLBACK_URL=$(grep "^OIDC_REDIRECT_URI=" "$ENV_FILE" | cut -d'=' -f2)
    if [ -z "$CALLBACK_URL" ]; then
        CALLBACK_URL="${BASE_URL}/auth/callback"
    fi
else
    CALLBACK_URL="${BASE_URL}/auth/callback"
fi

# Extract authorization code from redirect
get_auth_code() {
    local response=$(curl -s -b cookies_hammer.txt -i "${TRACCAR_URL}/api/oidc/authorize?client_id=kalamaps&redirect_uri=${CALLBACK_URL}&response_type=code&state=test123")
    echo "$response" | grep -oP 'code=\K[^&]*' | head -1
}

# 1. Check database for data in thinned tables
echo "=== Step 1: Verify Database Tables Have Data ==="
echo ""

TABLES=(
    "kalaMaps_8192m_2048min"
    "kalaMaps_1024m_512min"
    "kalaMaps_512m_256min"
    "kalaMaps_256m_128min"
    "kalaMaps_128m_64min"
    "kalaMaps_64m_64min"
    "kalaMaps_32m_64min"
    "kalaMaps_16m_64min"
    "kalaMaps_8m_64min"
)

echo "Checking table row counts..."
for table in "${TABLES[@]}"; do
    COUNT=$(docker exec kalamaps_postgis psql -U kalamaps_user -d traccar_db -t -c "SELECT COUNT(*) FROM \"${table}\";" 2>/dev/null | tr -d ' ')
    if [ "$COUNT" -gt 0 ]; then
        echo "  [OK] ${table}: ${COUNT} rows"
    else
        echo "  [ERROR] ${table}: ${COUNT} rows (EMPTY!)"
    fi
done
echo ""

# Get device IDs from database
echo "Getting device IDs from tc_positions..."
DEVICE_IDS=$(docker exec kalamaps_postgis psql -U kalamaps_user -d traccar_db -t -c "SELECT DISTINCT deviceid FROM tc_positions ORDER BY deviceid;" 2>/dev/null | tr -d ' ' | paste -sd ',' -)
echo "  Device IDs found: ${DEVICE_IDS}"
echo ""

# Get bounding box for devices
echo "Getting spatial extent of data..."
BBOX=$(docker exec kalamaps_postgis psql -U kalamaps_user -d traccar_db -t -c "
SELECT 
    ST_XMin(extent) || ',' || ST_YMin(extent) || ',' || ST_XMax(extent) || ',' || ST_YMax(extent)
FROM (
    SELECT ST_Extent(geom) as extent FROM tc_positions
) sub;" 2>/dev/null | tr -d ' ')
echo "  Bounding box (lon_min,lat_min,lon_max,lat_max): ${BBOX}"
echo ""

# Calculate appropriate tile coordinates for zoom 10
IFS=',' read -r LON_MIN LAT_MIN LON_MAX LAT_MAX <<< "$BBOX"
CENTER_COORDS=$(python3 -c "print(f'{($LON_MIN + $LON_MAX) / 2:.6f},{($LAT_MIN + $LAT_MAX) / 2:.6f}')")
CENTER_LON=$(echo "$CENTER_COORDS" | cut -d',' -f1)
CENTER_LAT=$(echo "$CENTER_COORDS" | cut -d',' -f2)

echo "  Data center point: ${CENTER_LON}, ${CENTER_LAT}"
echo ""

# 2. Login and get OIDC token
echo "=== Step 2: Authenticate ==="
echo ""

echo "Logging in as hammer user..."
curl -s -c cookies_hammer.txt -X POST ${TRACCAR_URL}/api/session \
    -H "Content-Type: application/x-www-form-urlencoded" \
    -d "email=hammer&password=changeme" > /dev/null

echo "Getting fresh OIDC authorization code and calling callback..."
# Get fresh code immediately before callback to avoid expiration
AUTH_CODE=$(get_auth_code)
if [ -z "$AUTH_CODE" ]; then
    echo "[ERROR] Failed to get authorization code"
    exit 1
fi

# Immediately call callback with fresh code (use localhost endpoint)
CALLBACK_ENDPOINT=$(echo "$CALLBACK_URL" | sed 's|http://[^/]*|http://localhost:27155|')
CALLBACK_RESP=$(curl -s -i -c cookies_hammer_oidc.txt "${CALLBACK_ENDPOINT}?code=${AUTH_CODE}&state=test123" 2>&1)

if echo "$CALLBACK_RESP" | grep -qi "set-cookie: km_session"; then
    echo "  [OK] KalaMaps callback set km_session identity cookie"
else
    echo "[ERROR] Failed to set cookie via callback"
    exit 1
fi
echo ""

# 3. Test MVT endpoints at different zoom levels
echo "=== Step 3: Test MVT Endpoints ==="
echo ""

# Function to convert lat/lon to tile coordinates
lat_lon_to_tile() {
    local zoom=$1
    local lat=$2
    local lon=$3
    
    python3 -c "
import math
zoom = $zoom
lat = $lat
lon = $lon
tile_x = int((lon + 180) / 360 * (2 ** zoom))
lat_rad = math.radians(lat)
tile_y = int((1 - math.log(math.tan(lat_rad) + 1/math.cos(lat_rad)) / math.pi) / 2 * (2 ** zoom))
print(f'{tile_x} {tile_y}')
"
}

# Test different zoom levels
ZOOM_LEVELS=(0 5 8 10 12 14 16 18)
PASSED=0
FAILED=0

for zoom in "${ZOOM_LEVELS[@]}"; do
    # Calculate tile coordinates for center point
    read -r TILE_X TILE_Y <<< $(lat_lon_to_tile $zoom $CENTER_LAT $CENTER_LON)
    
    echo "Test Zoom $zoom (Tile: $zoom/$TILE_X/$TILE_Y)"
    
    # Make request
    RESPONSE=$(curl -s -i -b cookies_hammer_oidc.txt \
        "${BASE_URL}/api/v1/mvt/${zoom}/${TILE_X}/${TILE_Y}.mvt?device_ids=${DEVICE_IDS}" 2>&1)
    
    STATUS=$(echo "$RESPONSE" | grep "HTTP" | head -1 | grep -oP '\d{3}')
    SOURCE_TABLE=$(echo "$RESPONSE" | grep -i "X-KalaMaps-Source:" | cut -d':' -f2 | tr -d ' \r')
    CONTENT_TYPE=$(echo "$RESPONSE" | grep -i "Content-Type:" | cut -d':' -f2 | tr -d ' \r')
    
    # Extract body (everything after the blank line)
    BODY=$(echo "$RESPONSE" | sed -n '/^\r$/,$p' | tail -n +2)
    BODY_SIZE=${#BODY}
    
    echo "  Status: $STATUS"
    echo "  Source Table: $SOURCE_TABLE"
    echo "  Content-Type: $CONTENT_TYPE"
    echo "  Body Size: $BODY_SIZE bytes"
    
    if [ "$STATUS" = "200" ]; then
        if [ "$BODY_SIZE" -gt 0 ]; then
            echo "  [OK] PASS: Data returned"
            ((PASSED++))
        else
            echo "  [FAIL] FAIL: 200 OK but no data"
            ((FAILED++))
        fi
    elif [ "$STATUS" = "204" ]; then
        echo "  [WARN]  WARN: No content (204) - tile may be outside data extent"
    else
        echo "  [FAIL] FAIL: Unexpected status $STATUS"
        ((FAILED++))
    fi
    echo ""
done

# 4. Test specific table queries directly
echo "=== Step 4: Direct Table Query Test ==="
echo ""

for table in "${TABLES[@]}"; do
    echo "Testing ${table}..."
    
    # Get a sample point from the table
    SAMPLE=$(docker exec kalamaps_postgis psql -U kalamaps_user -d traccar_db -t -c "
    SELECT 
        deviceid,
        ST_X(geom) as lon,
        ST_Y(geom) as lat,
        fixtime
    FROM \"${table}\"
    LIMIT 1;" 2>/dev/null)
    
    if [ -n "$SAMPLE" ]; then
        echo "  [OK] Sample data found: ${SAMPLE}"
    else
        echo "  [FAIL] No data in ${table}"
    fi
done
echo ""

# 5. Summary
echo "=== Test Summary ==="
echo "MVT Endpoint Tests: $PASSED passed, $FAILED failed"
echo ""

if [ "$DATA_IN_TILE" -gt 0 ]; then
    echo "  [OK] Data exists in calculated tile bounds"
else
    echo "  [ERROR] No data in calculated tile - coordinate calculation may be off"
    exit 1
fi
if [ $FAILED -gt 0 ]; then
    echo "Some tests failed - check MVT endpoint configuration"
    exit 1
else
    echo "[OK] MVT data verification complete!"
    exit 0
fi
