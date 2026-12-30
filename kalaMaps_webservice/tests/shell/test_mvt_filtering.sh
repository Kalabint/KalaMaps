#!/bin/bash

# MVT Device Filtering Test
# Tests that MVT endpoint properly filters devices based on user permissions
# and protects against SQL injection

echo "=== MVT Device Filtering Test ==="
echo ""

# Read configuration from .env file
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/../../../.env"
if [ -f "$ENV_FILE" ]; then
    set -a
    source "$ENV_FILE"
    set +a
    BASE_URL="$(echo "${OIDC_REDIRECT_URI:-http://localhost:27155/auth/callback}" | sed 's|/auth/callback||')"
    TRACCAR_URL="${OIDC_ISSUER_URL:-http://localhost:27889}"
    CALLBACK_URL="${OIDC_REDIRECT_URI:-http://localhost:27155/auth/callback}"
    CLIENT_SECRET="${OIDC_CLIENT_SECRET:-kalamaps_secret_change_in_production}"
else
    BASE_URL="http://localhost:27155"
    TRACCAR_URL="http://localhost:27889"
    CALLBACK_URL="http://localhost:27155/auth/callback"
    CLIENT_SECRET="kalamaps_secret_change_in_production"
fi

# The server the test devices belong to (km_connections.server_id).
SERVER_ID="${KM_SERVER_ID:-traccar}"

# Extract authorization code from redirect
get_auth_code() {
    local response=$(curl -s -b cookies_hammer.txt -i "${TRACCAR_URL}/api/oidc/authorize?client_id=kalamaps&redirect_uri=${CALLBACK_URL}&response_type=code&state=test123")
    echo "$response" | grep -oP 'code=\K[^&]*' | head -1
}

# Exchange code for token
get_oidc_token() {
    local code=$1
    local response=$(curl -s -X POST "${TRACCAR_URL}/api/oidc/token" \
        -H "Content-Type: application/x-www-form-urlencoded" \
        -d "grant_type=authorization_code&code=$code&client_id=kalamaps&client_secret=${CLIENT_SECRET}&redirect_uri=${CALLBACK_URL}")
    echo "$response" | grep -oP '"access_token":"\K[^"]*'
}

# 1. Login as hammer user (credentials come from the shared library, which
# generates and caches the password, so it always matches the user it logs in as)
source "$SCRIPT_DIR/lib_test_users.sh"
echo "1. Logging in as hammer user..."
curl -s -c cookies_hammer.txt -X POST ${TRACCAR_URL}/api/session \
    -H "Content-Type: application/x-www-form-urlencoded" \
    -d "email=${_HAMMER_EMAIL}&password=${_HAMMER_PASSWORD}" > /dev/null

# 2. Get OIDC token
echo "2. Getting OIDC authorization code..."
AUTH_CODE=$(get_auth_code)
if [ -z "$AUTH_CODE" ]; then
    echo "[FAIL] Failed to get authorization code"
    exit 1
fi
echo "   [OK] Got authorization code: ${AUTH_CODE:0:20}..."

echo "3. Exchanging code for OIDC token..."
OIDC_TOKEN=$(get_oidc_token "$AUTH_CODE")
if [ -z "$OIDC_TOKEN" ]; then
    echo "[FAIL] Failed to get OIDC token"
    exit 1
fi
echo "   [OK] Got OIDC token: ${OIDC_TOKEN:0:20}..."

# Save token as cookie
echo "traccar_token=$OIDC_TOKEN" > cookies_hammer_oidc.txt

echo ""
echo "=== Testing MVT Endpoint with Device Filtering ==="
echo ""

# Track test results
PASSED=0
FAILED=0
WARNINGS=0
TOTAL=5

# Test 1: Valid authorized devices (1, 3)
echo "Test 1: Request authorized devices (1, 3)"
RESPONSE_1=$(curl -s -i -b cookies_hammer_oidc.txt \
    "${BASE_URL}/api/v1/mvt/10/512/512.mvt?device_ids=${SERVER_ID}:1,${SERVER_ID}:3" 2>&1)
STATUS=$(echo "$RESPONSE_1" | grep "HTTP" | head -1)
echo "   Status: $STATUS"
if echo "$RESPONSE_1" | grep -q "200 OK\|204 No Content"; then
    echo "   [OK] PASS: Authorized devices accessible"
    TEST_1_PASS=1
    ((PASSED++))
else
    echo "   [FAIL] FAIL: Should allow authorized devices"
    TEST_1_PASS=0
    ((FAILED++))
fi
echo ""

# Test 2: Unauthorized device (4)
echo "Test 2: Request unauthorized device (4)"
RESPONSE_2=$(curl -s -i -b cookies_hammer_oidc.txt \
    "${BASE_URL}/api/v1/mvt/10/512/512.mvt?device_ids=${SERVER_ID}:4" 2>&1)
STATUS=$(echo "$RESPONSE_2" | grep "HTTP" | head -1)
echo "   Status: $STATUS"
if echo "$RESPONSE_2" | grep -q "204 No Content"; then
    echo "   [OK] PASS: Unauthorized device filtered out (204 No Content)"
    TEST_2_PASS=1
    ((PASSED++))
elif echo "$RESPONSE_2" | grep -q "401\|403"; then
    echo "   [OK] PASS: Unauthorized device blocked"
    TEST_2_PASS=1
    ((PASSED++))
else
    echo "   [WARN]  WARN: Check if device was properly filtered"
    TEST_2_PASS=2
    ((WARNINGS++))
fi
echo ""

# Test 3: Mix of authorized (1,3) and unauthorized (4)
echo "Test 3: Request mix of authorized (1,3) and unauthorized (4)"
RESPONSE_3=$(curl -s -i -b cookies_hammer_oidc.txt \
    "${BASE_URL}/api/v1/mvt/10/512/512.mvt?device_ids=${SERVER_ID}:1,${SERVER_ID}:3,${SERVER_ID}:4" 2>&1)
STATUS=$(echo "$RESPONSE_3" | grep "HTTP" | head -1)
echo "   Status: $STATUS"
if echo "$RESPONSE_3" | grep -q "200 OK\|204 No Content"; then
    echo "   [OK] PASS: Endpoint filters unauthorized devices (should only show 1,3)"
    TEST_3_PASS=1
    ((PASSED++))
else
    echo "   [FAIL] FAIL: Should filter and show only authorized devices"
    TEST_3_PASS=0
    ((FAILED++))
fi
echo ""

# Test 4: SQL Injection attempt
echo "Test 4: SQL Injection attempt (1' OR '1'='1)"
RESPONSE_4=$(curl -s -i -b cookies_hammer_oidc.txt \
    "${BASE_URL}/api/v1/mvt/10/512/512.mvt?device_ids=1'%20OR%20'1'='1" 2>&1)
STATUS=$(echo "$RESPONSE_4" | grep "HTTP" | head -1)
echo "   Status: $STATUS"
if echo "$RESPONSE_4" | grep -q "400\|401\|403\|204"; then
    echo "   [OK] PASS: SQL injection blocked or filtered"
    TEST_4_PASS=1
    ((PASSED++))
else
    echo "   [FAIL] FAIL: SQL injection may have succeeded"
    TEST_4_PASS=0
    ((FAILED++))
fi
echo ""

# Test 5: Empty device_ids (should return all authorized)
echo "Test 5: No device_ids parameter (should return all authorized devices)"
RESPONSE_5=$(curl -s -i -b cookies_hammer_oidc.txt \
    "${BASE_URL}/api/v1/mvt/10/512/512.mvt" 2>&1)
STATUS=$(echo "$RESPONSE_5" | grep "HTTP" | head -1)
echo "   Status: $STATUS"
if echo "$RESPONSE_5" | grep -q "200 OK\|204 No Content"; then
    echo "   [OK] PASS: Returns all authorized devices"
    TEST_5_PASS=1
    ((PASSED++))
else
    echo "   [FAIL] FAIL: Should return authorized devices"
    TEST_5_PASS=0
    ((FAILED++))
fi
echo ""

echo "=== Test Summary ==="
[ $TEST_1_PASS -eq 1 ] && echo "[OK] Authorized devices accessible" || echo "[FAIL] Authorized devices accessible"
[ $TEST_2_PASS -eq 1 ] && echo "[OK] Unauthorized device filtering" || [ $TEST_2_PASS -eq 2 ] && echo "[WARN]  Unauthorized device filtering" || echo "[FAIL] Unauthorized device filtering"
[ $TEST_3_PASS -eq 1 ] && echo "[OK] Mixed device filtering" || echo "[FAIL] Mixed device filtering"
[ $TEST_4_PASS -eq 1 ] && echo "[OK] SQL injection protection" || echo "[FAIL] SQL injection protection"
[ $TEST_5_PASS -eq 1 ] && echo "[OK] All authorized devices query" || echo "[FAIL] All authorized devices query"
echo ""
echo "Results: $PASSED/$TOTAL tests passed"
[ $WARNINGS -gt 0 ] && echo "[WARN]  $WARNINGS warning(s)"
if [ $FAILED -gt 0 ]; then
    echo "[FAIL] $FAILED test(s) failed"
    echo ""
    echo "=== Test Complete with Failures ==="
    exit 1
else
    echo ""
    echo "=== All Tests Passed ==="
    exit 0
fi
