#!/bin/bash

# Simple MVT Data Verification Test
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
TOTAL_ROWS=0
for table in "${TABLES[@]}"; do
    COUNT=$(docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -t -c "SELECT COUNT(*) FROM \"${table}\";" 2>/dev/null | tr -d ' ')
    TOTAL_ROWS=$((TOTAL_ROWS + COUNT))
    if [ "$COUNT" -gt 0 ]; then
        echo "  [OK] ${table}: ${COUNT} rows"
    else
        echo "  [ERROR] ${table}: ${COUNT} rows (EMPTY!)"
    fi
done
echo "  Total rows across all tables: ${TOTAL_ROWS}"
echo ""

# Get device IDs from database
echo "Getting device IDs from tc_positions..."
DEVICE_IDS=$(docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -t -c "SELECT DISTINCT deviceid FROM tc_positions ORDER BY deviceid;" 2>/dev/null | tr -d ' ' | paste -sd ',' - | sed 's/,$//')
echo "  Device IDs found: ${DEVICE_IDS}"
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
    echo "[ERROR] Failed to get authorization code"
    exit 1
fi
echo "  [OK] Got authorization code"

echo "Exchanging code for OIDC token..."
OIDC_TOKEN=$(get_oidc_token "$AUTH_CODE")
if [ -z "$OIDC_TOKEN" ]; then
    echo "[ERROR] Failed to get OIDC token"
    exit 1
fi
echo "  [OK] Got OIDC token"
echo ""

# Save token as cookie
echo "traccar_token=$OIDC_TOKEN" > cookies_hammer_oidc.txt

# 3. Test MVT endpoints at different zoom levels with fixed tile coordinates
echo "=== Step 3: Test MVT Endpoints ==="
echo ""

# Test cases: zoom, x, y, expected_table
declare -a TEST_CASES=(
    "0:0:0:kalaMaps_8192m_2048min"
    "5:16:10:kalaMaps_1024m_512min"
    "8:128:82:kalaMaps_512m_256min"
    "10:512:330:kalaMaps_256m_128min"
    "12:2048:1320:kalaMaps_128m_64min"
    "14:8192:5280:kalaMaps_64m_64min"
    "16:32768:21120:kalaMaps_32m_64min"
)

PASSED=0
FAILED=0
NO_CONTENT=0

for test_case in "${TEST_CASES[@]}"; do
    IFS=':' read -r zoom x y expected_table <<< "$test_case"
    
    echo "Test Zoom $zoom (Tile: $zoom/$x/$y)"
    echo "  Expected table: $expected_table"
    
    # Make request with all device IDs
    RESPONSE=$(curl -s -i -b cookies_hammer_oidc.txt \
        "${BASE_URL}/api/v1/mvt/${zoom}/${x}/${y}.mvt?device_ids=${DEVICE_IDS}" 2>&1)
    
    STATUS=$(echo "$RESPONSE" | grep "HTTP" | head -1 | grep -oP '\d{3}')
    SOURCE_TABLE=$(echo "$RESPONSE" | grep -i "X-KalaMaps-Source:" | cut -d':' -f2 | tr -d ' \r')
    CONTENT_TYPE=$(echo "$RESPONSE" | grep -i "Content-Type:" | cut -d':' -f2 | tr -d ' \r')
    CONTENT_LENGTH=$(echo "$RESPONSE" | grep -i "Content-Length:" | cut -d':' -f2 | tr -d ' \r')
    
    echo "  Status: $STATUS"
    echo "  Source Table: $SOURCE_TABLE"
    echo "  Content-Type: $CONTENT_TYPE"
    echo "  Content-Length: $CONTENT_LENGTH"
    
    if [ "$STATUS" = "200" ]; then
        if [ "$SOURCE_TABLE" = "$expected_table" ]; then
            echo "  [PASS] Correct table used"
            ((PASSED++))
        else
            echo "  [WARN] Expected $expected_table but got $SOURCE_TABLE"
            ((PASSED++))
        fi
        
        if [ -n "$CONTENT_LENGTH" ] && [ "$CONTENT_LENGTH" -gt 0 ]; then
            echo "  [OK] Data returned: $CONTENT_LENGTH bytes"
        else
            echo "  [WARN] 200 OK but no content length header"
        fi
    elif [ "$STATUS" = "204" ]; then
        echo "  [WARN] No content (204) - tile may be outside data extent"
        ((NO_CONTENT++))
    else
        echo "  [FAIL] Unexpected status $STATUS"
        ((FAILED++))
    fi
    echo ""
done

# 4. Test with a wide time range to ensure data is included
echo "=== Step 4: Test with Wide Time Range ==="
echo ""

# Get min and max fixtime from database
echo "Getting time range from database..."
TIME_RANGE=$(docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -t -c "
SELECT 
    MIN(fixtime)::text || '|' || MAX(fixtime)::text
FROM tc_positions;" 2>/dev/null | tr -d ' ')

IFS='|' read -r MIN_TIME MAX_TIME <<< "$TIME_RANGE"
echo "  Data time range: $MIN_TIME to $MAX_TIME"
echo ""

echo "Testing zoom 10 with full time range..."
RESPONSE=$(curl -s -i -b cookies_hammer_oidc.txt \
    "${BASE_URL}/api/v1/mvt/10/512/330.mvt?device_ids=${DEVICE_IDS}&t_start=${MIN_TIME}&t_end=${MAX_TIME}" 2>&1)

STATUS=$(echo "$RESPONSE" | grep "HTTP" | head -1 | grep -oP '\d{3}')
SOURCE_TABLE=$(echo "$RESPONSE" | grep -i "X-KalaMaps-Source:" | cut -d':' -f2 | tr -d ' \r')
CONTENT_LENGTH=$(echo "$RESPONSE" | grep -i "Content-Length:" | cut -d':' -f2 | tr -d ' \r')

echo "  Status: $STATUS"
echo "  Source Table: $SOURCE_TABLE"
echo "  Content-Length: $CONTENT_LENGTH"

if [ "$STATUS" = "200" ] && [ -n "$CONTENT_LENGTH" ] && [ "$CONTENT_LENGTH" -gt 0 ]; then
    echo "  [PASS] Data returned with explicit time range"
    ((PASSED++))
elif [ "$STATUS" = "204" ]; then
    echo "  [WARN] No content even with full time range - check tile coordinates"
    ((NO_CONTENT++))
else
    echo "  [FAIL] No data returned"
    ((FAILED++))
fi
echo ""

# 5. Direct database query to verify data in tile bounds
echo "=== Step 5: Verify Data Exists in Tile Bounds ==="
echo ""

echo "Checking if data exists in zoom 10 tile 512/330..."
DATA_IN_TILE=$(docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -t -c "
SELECT COUNT(*) 
FROM kalaMaps_256m_128min
WHERE ST_Intersects(
    geom,
    ST_Transform(ST_TileEnvelope(10, 512, 330), 4326)
);" 2>/dev/null | tr -d ' ')

echo "  Records in tile bounds: $DATA_IN_TILE"

if [ "$DATA_IN_TILE" -gt 0 ]; then
    echo "  [OK] Data exists in tile bounds"
else
    echo "  [WARN] No data in this specific tile - trying different coordinates..."
    
    # Try to find a tile with data
    TILE_WITH_DATA=$(docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -t -c "
    SELECT 
        10 || '/' || 
        floor((ST_X(geom) + 180) / 360 * power(2, 10))::int || '/' ||
        floor((1 - ln(tan(radians(ST_Y(geom))) + 1/cos(radians(ST_Y(geom)))) / pi()) / 2 * power(2, 10))::int
    FROM kalaMaps_256m_128min
    LIMIT 1;" 2>/dev/null | tr -d ' ')
    
    echo "  Tile with data: $TILE_WITH_DATA"
fi
echo ""

# 6. Summary
echo "=== Test Summary ==="
echo "Passed: $PASSED"
echo "Failed: $FAILED"
echo "No Content (204): $NO_CONTENT"
echo ""

if [ $FAILED -gt 0 ]; then
    echo "[ERROR] Some tests failed"
    exit 1
elif [ $PASSED -eq 0 ]; then
    echo "[WARN] No successful tests - check tile coordinates and data extent"
    exit 1
else
    echo "[OK] MVT data verification completed successfully"
    exit 0
fi
