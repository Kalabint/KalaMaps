#!/bin/bash

# MVT Data Verification Test
# Tests that MVT endpoint returns actual data from the thinned tables

set -e

echo "=== MVT Data Verification Test ==="
echo ""

# Source the test user library
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/lib_test_users.sh"

BASE_URL="http://localhost:27155"
TRACCAR_URL="http://localhost:27889"

# Extract authorization code from redirect
get_auth_code() {
    local response=$(curl -s -b cookies_hammer.txt -i "${TRACCAR_URL}/api/oidc/authorize?client_id=kalamaps&redirect_uri=${BASE_URL}/auth/callback&response_type=code&state=test123")
    echo "$response" | grep -oP 'code=\K[^&]*' | head -1
}

# Exchange code for token
get_oidc_token() {
    local code=$1
    local response=$(curl -s -X POST "${TRACCAR_URL}/api/oidc/token" \
        -H "Content-Type: application/x-www-form-urlencoded" \
        -d "grant_type=authorization_code&code=$code&client_id=kalamaps&client_secret=kalamaps_secret_change_in_production&redirect_uri=${BASE_URL}/auth/callback")
    echo "$response" | grep -oP '"access_token":"\K[^"]*'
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
    COUNT=$(docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -t -c "SELECT COUNT(*) FROM \"${table}\";" 2>/dev/null | tr -d ' ')
    if [ "$COUNT" -gt 0 ]; then
        echo "  ✅ ${table}: ${COUNT} rows"
    else
        echo "  ❌ ${table}: ${COUNT} rows (EMPTY!)"
    fi
done
echo ""

# Get device IDs from database
echo "Getting device IDs from tc_positions..."
DEVICE_IDS=$(docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -t -c "SELECT DISTINCT deviceid FROM tc_positions ORDER BY deviceid;" 2>/dev/null | tr -d ' ' | paste -sd ',' -)
echo "  Device IDs found: ${DEVICE_IDS}"
echo ""

# Get bounding box for devices
echo "Getting spatial extent of data..."
BBOX=$(docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -t -c "
SELECT 
    ST_XMin(extent) || ',' || ST_YMin(extent) || ',' || ST_XMax(extent) || ',' || ST_YMax(extent)
FROM (
    SELECT ST_Extent(geom) as extent FROM tc_positions
) sub;" 2>/dev/null | tr -d ' ')
echo "  Bounding box (lon_min,lat_min,lon_max,lat_max): ${BBOX}"
echo ""

# Calculate appropriate tile coordinates for zoom 10
IFS=',' read -r LON_MIN LAT_MIN LON_MAX LAT_MAX <<< "$BBOX"
CENTER_LON=$(echo "scale=6; ($LON_MIN + $LON_MAX) / 2" | bc)
CENTER_LAT=$(echo "scale=6; ($LAT_MIN + $LAT_MAX) / 2" | bc)

echo "  Data center point: ${CENTER_LON}, ${CENTER_LAT}"
echo ""

# 2. Login and get OIDC token
echo "=== Step 2: Authenticate ==="
echo ""

echo "Logging in as hammer user..."
curl -s -c cookies_hammer.txt -X POST ${TRACCAR_URL}/api/session \
    -H "Content-Type: application/x-www-form-urlencoded" \
    -d "email=hammer&password=changeme" > /dev/null

echo "Getting OIDC authorization code..."
AUTH_CODE=$(get_auth_code)
if [ -z "$AUTH_CODE" ]; then
    echo "❌ Failed to get authorization code"
    exit 1
fi
echo "  ✅ Got authorization code"

echo "Exchanging code for OIDC token..."
OIDC_TOKEN=$(get_oidc_token "$AUTH_CODE")
if [ -z "$OIDC_TOKEN" ]; then
    echo "❌ Failed to get OIDC token"
    exit 1
fi
echo "  ✅ Got OIDC token"
echo ""

# Save token as cookie
echo "traccar_token=$OIDC_TOKEN" > cookies_hammer_oidc.txt

# 3. Test MVT endpoints at different zoom levels
echo "=== Step 3: Test MVT Endpoints ==="
echo ""

# Function to convert lat/lon to tile coordinates
lat_lon_to_tile() {
    local zoom=$1
    local lat=$2
    local lon=$3
    
    # Calculate tile X
    local n=$(echo "2^$zoom" | bc)
    local x=$(echo "scale=0; ($lon + 180) / 360 * $n" | bc)
    
    # Calculate tile Y
    local lat_rad=$(echo "scale=10; $lat * 3.14159265359 / 180" | bc -l)
    local y=$(echo "scale=0; (1 - l(s($lat_rad) + 1) / l(s($lat_rad) - 1) / 2 / 3.14159265359) / 2 * $n" | bc -l)
    
    echo "${x%.*} ${y%.*}"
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
            echo "  ✅ PASS: Data returned"
            ((PASSED++))
        else
            echo "  ❌ FAIL: 200 OK but no data"
            ((FAILED++))
        fi
    elif [ "$STATUS" = "204" ]; then
        echo "  ⚠️  WARN: No content (204) - tile may be outside data extent"
    else
        echo "  ❌ FAIL: Unexpected status $STATUS"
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
    SAMPLE=$(docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -t -c "
    SELECT 
        deviceid,
        ST_X(geom) as lon,
        ST_Y(geom) as lat,
        fixtime
    FROM \"${table}\"
    LIMIT 1;" 2>/dev/null)
    
    if [ -n "$SAMPLE" ]; then
        echo "  ✅ Sample data found: ${SAMPLE}"
    else
        echo "  ❌ No data in ${table}"
    fi
done
echo ""

# 5. Summary
echo "=== Test Summary ==="
echo "MVT Endpoint Tests: $PASSED passed, $FAILED failed"
echo ""

if [ $FAILED -gt 0 ]; then
    echo "❌ Some tests failed - check MVT endpoint configuration"
    exit 1
else
    echo "✅ All MVT data verification tests passed"
    exit 0
fi
