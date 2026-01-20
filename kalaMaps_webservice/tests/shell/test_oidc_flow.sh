#!/bin/bash

# OIDC Flow Test Script - Consolidated OIDC-Only Architecture
# Tests the complete OIDC authentication flow including:
# - Authorization and token exchange
# - URL parameter preservation
# - Logout functionality
# - Protected route access

# Load shared library for user management
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib_test_users.sh"

# Read configuration from .env file
ENV_FILE="$SCRIPT_DIR/../../../.env"
if [ -f "$ENV_FILE" ]; then
    # Source the .env file to get variables
    set -a
    source "$ENV_FILE"
    set +a
    
    # Extract host and port from OIDC_ISSUER_URL or fall back to defaults
    if [ -n "$OIDC_ISSUER_URL" ]; then
        BASE_URL="$OIDC_ISSUER_URL"
    else
        BASE_URL="http://localhost:27889"
    fi
    
    # Extract KalaMaps URL from OIDC_REDIRECT_URI or use default
    if [ -n "$OIDC_REDIRECT_URI" ]; then
        KALAMAPS_URL=$(echo "$OIDC_REDIRECT_URI" | sed 's|/auth/callback||')
    else
        KALAMAPS_URL="http://localhost:27155"
    fi
    
    CALLBACK_URL="${OIDC_REDIRECT_URI:-${KALAMAPS_URL}/auth/callback}"
    CLIENT_ID="${OIDC_CLIENT_ID:-kalamaps}"
    CLIENT_SECRET="${OIDC_CLIENT_SECRET:-kalamaps_secret_change_in_production}"
else
    # Fallback to defaults if .env not found
    BASE_URL="http://localhost:27889"
    KALAMAPS_URL="http://localhost:27155"
    CALLBACK_URL="${KALAMAPS_URL}/auth/callback"
    CLIENT_ID="kalamaps"
    CLIENT_SECRET="kalamaps_secret_change_in_production"
fi

echo "=== OIDC Flow Test - Consolidated Architecture ==="
echo "Traccar URL: $BASE_URL"
echo "KalaMaps URL: $KALAMAPS_URL"
echo "Callback URL: $CALLBACK_URL"
echo ""

# Setup: Create or verify test user using shared library
echo "0. Setting up test user..."
if ! create_or_verify_hammer_user "$BASE_URL" "/tmp/oidc_test_session.txt"; then
    echo "   [FAIL] Failed to setup test user"
    exit 1
fi
echo "   [OK] Test user ready (ID: $HAMMER_USER_ID)"

# Create test devices if they don't exist
DEVICE_COUNT=$(docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -t -c "SELECT COUNT(*) FROM tc_devices;" 2>/dev/null | tr -d ' ')

if [ "$DEVICE_COUNT" = "0" ] || [ -z "$DEVICE_COUNT" ]; then
    echo "   Creating 5 test devices..."
    
    # Create 5 devices
    for i in {1..5}; do
        docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -c "INSERT INTO tc_devices (id, name, uniqueid, disabled) VALUES ($i, 'Test Device $i', 'device_$i', false) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, uniqueid = EXCLUDED.uniqueid;" > /dev/null 2>&1
    done
    
    # Assign devices to hammer user (id=2)
    for i in {1..5}; do
        docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -c "INSERT INTO tc_user_device (userid, deviceid) VALUES (2, $i) ON CONFLICT DO NOTHING;" > /dev/null 2>&1
    done
    
    # Update sequence
    docker exec kalaMaps_postgis psql -U kalamaps_user -d traccar_db -c "SELECT setval('tc_devices_id_seq', (SELECT MAX(id) FROM tc_devices));" > /dev/null 2>&1
    
    echo "   [OK] Test devices created and assigned to hammer user"
else
    echo "   [OK] Test devices already exist"
fi
echo ""

# Test 1: OIDC Authorization Flow
echo "1. Testing OIDC authorize endpoint (unauthenticated)..."
RESPONSE=$(curl -s -I "${BASE_URL}/api/oidc/authorize?client_id=${CLIENT_ID}&redirect_uri=${CALLBACK_URL}&response_type=code&scope=openid+profile+email&state=test123" 2>&1)
STATUS=$(echo "$RESPONSE" | grep "HTTP" | head -1)
LOCATION=$(echo "$RESPONSE" | grep -i "Location:" | head -1 | sed 's/Location: //' | tr -d '\r')
echo "   Status: $STATUS"

RETURN_PARAM=$(echo "$LOCATION" | grep -o 'return=[^&]*' | cut -d'=' -f2-)
if [ ! -z "$RETURN_PARAM" ]; then
    DECODED_RETURN=$(echo "$RETURN_PARAM" | sed 's/%2F/\//g; s/%3A/:/g; s/%3F/?/g; s/%3D/=/g; s/%26/\&/g; s/%2B/+/g')
    echo "   [OK] Return parameter found: $DECODED_RETURN"
else
    echo "   [FAIL] No return parameter in redirect"
fi
echo ""

# Test 2: Login and get authorization code
echo "2. Testing login and authorization code flow..."
LOGIN_RESPONSE=$(curl -s -c /tmp/traccar_cookies.txt -X POST "${BASE_URL}/api/session" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "email=${_HAMMER_EMAIL}&password=${_HAMMER_PASSWORD}" 2>&1)

if echo "$LOGIN_RESPONSE" | grep -q '"id":'; then
    echo "   [OK] Login successful"
    
    AUTH_REDIRECT=$(curl -s -b /tmp/traccar_cookies.txt -I "${BASE_URL}/api/oidc/authorize?client_id=${CLIENT_ID}&redirect_uri=${CALLBACK_URL}&response_type=code&scope=openid+profile+email&state=test456" 2>&1)
    CODE=$(echo "$AUTH_REDIRECT" | grep -i "Location:" | grep -o "code=[^&]*" | cut -d'=' -f2 | tr -d '\r')
    
    if [ ! -z "$CODE" ]; then
        echo "   [OK] Authorization code received: ${CODE:0:20}..."
    else
        echo "   [FAIL] No authorization code received"
    fi
else
    echo "   [FAIL] Login failed"
fi
echo ""

# Test 3: Token exchange
if [ ! -z "$CODE" ]; then
    echo "3. Testing token exchange..."
    CREDENTIALS=$(echo -n "${CLIENT_ID}:${CLIENT_SECRET}" | base64)
    TOKEN_RESPONSE=$(curl -s -X POST "${BASE_URL}/api/oidc/token" \
      -H "Content-Type: application/x-www-form-urlencoded" \
      -H "Authorization: Basic ${CREDENTIALS}" \
      -d "grant_type=authorization_code&code=${CODE}&redirect_uri=${CALLBACK_URL}&client_id=${CLIENT_ID}" 2>&1)
    
    ACCESS_TOKEN=$(echo $TOKEN_RESPONSE | grep -o '"access_token":"[^"]*"' | cut -d'"' -f4)
    if [ ! -z "$ACCESS_TOKEN" ]; then
        echo "   [OK] Access token received: ${ACCESS_TOKEN:0:30}..."
    else
        echo "   [FAIL] No access token received"
    fi
else
    echo "3. Skipping token exchange - no authorization code"
fi
echo ""

# Test 4: Userinfo endpoint (used by consolidated auth middleware)
if [ ! -z "$ACCESS_TOKEN" ]; then
    echo "4. Testing userinfo endpoint (consolidated auth uses this)..."
    USERINFO=$(curl -s "${BASE_URL}/api/oidc/userinfo" \
      -H "Authorization: Bearer ${ACCESS_TOKEN}" 2>&1)
    USER_SUB=$(echo "$USERINFO" | grep -o '"sub":"[^"]*"' | cut -d'"' -f4)
    USER_NAME=$(echo "$USERINFO" | grep -o '"name":"[^"]*"' | cut -d'"' -f4)
    
    if [ ! -z "$USER_SUB" ] && [ ! -z "$USER_NAME" ]; then
        echo "   [OK] User ID: $USER_SUB, Name: $USER_NAME"
        echo "   [OK] Bearer token authentication works!"
    else
        echo "   [FAIL] Could not get user info from Bearer token"
    fi
else
    echo "4. Skipping userinfo test - no access token"
fi
echo ""

# Test 5: Complete KalaMaps flow (callback + protected route)
if [ ! -z "$CODE" ]; then
    echo "5. Testing complete KalaMaps OIDC flow..."
    
    # Check KalaMaps .env configuration
    KALAMAPS_ENV="$SCRIPT_DIR/../../../.env"
    if [ -f "$KALAMAPS_ENV" ]; then
        OIDC_ISSUER=$(grep "^OIDC_ISSUER_URL=" "$KALAMAPS_ENV" | cut -d'=' -f2)
        OIDC_TOKEN=$(grep "^OIDC_TOKEN_URL=" "$KALAMAPS_ENV" | cut -d'=' -f2)
        
        # Check if OIDC URLs point to external URLs instead of local network
        # Allow localhost, 127.0.0.1, and private IP ranges (10.x.x.x, 192.168.x.x, 172.16-31.x.x)
        if echo "$OIDC_ISSUER" | grep -qE "https?://"; then
            if ! echo "$OIDC_ISSUER" | grep -qE "localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\."; then
                echo "WARNING: OIDC_ISSUER_URL points to external URL: $OIDC_ISSUER"
                echo "Fix: Update .env to use local network address"
                echo "Then restart: docker compose restart kalamaps_webservice"
            fi
        fi
        if echo "$OIDC_TOKEN" | grep -qE "https?://"; then
            if ! echo "$OIDC_TOKEN" | grep -qE "localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\."; then
                echo "WARNING: OIDC_TOKEN_URL points to external URL: $OIDC_TOKEN"
                echo "Fix: Update .env to use local network address"
            fi
        fi
    fi
    
    # Use proper OIDC start flow to get state cookie (don't follow redirects)
    echo "   Starting OIDC flow through /auth/oidc..."
    OIDC_START=$(curl -s -i -c /tmp/kalamaps_cookies.txt "${KALAMAPS_URL}/auth/oidc" 2>&1)
    
    # Extract the state from the redirect URL
    STATE_PARAM=$(echo "$OIDC_START" | grep -i "Location:" | tail -1 | grep -o "state=[^&]*" | cut -d'=' -f2 | tr -d '\r')
    
    if [ -z "$STATE_PARAM" ]; then
        echo "   [FAIL] Could not extract state parameter from /auth/oidc redirect"
        CALLBACK_SUCCESS=0
        MAP_SUCCESS=0
    else
        echo "   State parameter: ${STATE_PARAM:0:20}..."
        
        # Get authorization code with the proper state (using Traccar session)
        AUTH_REDIRECT=$(curl -s -b /tmp/traccar_cookies.txt -I "${BASE_URL}/api/oidc/authorize?client_id=${CLIENT_ID}&redirect_uri=${CALLBACK_URL}&response_type=code&scope=openid+profile+email&state=${STATE_PARAM}" 2>&1)
        KALA_CODE=$(echo "$AUTH_REDIRECT" | grep -i "Location:" | grep -o "code=[^&]*" | cut -d'=' -f2 | tr -d '\r')
    
        # Call KalaMaps callback with valid state cookie
        CALLBACK_RESP=$(curl -s -i -b /tmp/kalamaps_cookies.txt -c /tmp/kalamaps_cookies.txt "${CALLBACK_URL}?code=${KALA_CODE}&state=${STATE_PARAM}" 2>&1)
        
        if echo "$CALLBACK_RESP" | grep -q "set-cookie: traccar_token"; then
            echo "   [OK] KalaMaps callback set traccar_token cookie"
            CALLBACK_SUCCESS=1
            
            # Test protected route using the same host
            MAP_RESP=$(curl -s -i -b /tmp/kalamaps_cookies.txt "${KALAMAPS_URL}/map" 2>&1)
            if echo "$MAP_RESP" | grep -q "200 OK"; then
                echo "   [OK] Protected route /map accessible with cookie"
                MAP_SUCCESS=1
            else
                echo "   [FAIL] Protected route /map not accessible"
                MAP_SUCCESS=0
            fi
        else
            echo "   [FAIL] KalaMaps callback did not set cookie"
            echo "   [TIP] Check KalaMaps logs: docker logs kalamaps_webservice --tail 50"
            CALLBACK_SUCCESS=0
            MAP_SUCCESS=0
        fi
    fi
else
    echo "5. Skipping KalaMaps flow test - no authorization code"
    CALLBACK_SUCCESS=0
    MAP_SUCCESS=0
fi
echo ""

# Test 6: CSRF Protection - State validation
echo "6. Testing CSRF protection (state validation)..."
# Try to call callback without state cookie (should fail with 400)
CSRF_TEST=$(curl -s -i "${CALLBACK_URL}?code=fake_code&state=fake_state" 2>&1)
HTTP_STATUS=$(echo "$CSRF_TEST" | grep "HTTP" | head -1)
echo "   Response: $HTTP_STATUS"

if echo "$CSRF_TEST" | grep -qE "400|Invalid OIDC state"; then
    echo "   [OK] Callback rejects request without valid state cookie"
    CSRF_SUCCESS=1
else
    echo "   [FAIL] Callback accepted request without valid state (CSRF vulnerability!)"
    echo "   Debug: First 5 lines of response:"
    echo "$CSRF_TEST" | head -5
    CSRF_SUCCESS=0
fi
echo ""

# Test 7: URL parameter preservation
echo "7. Testing URL parameter preservation..."
PARAM_TEST=$(curl -s -i "${KALAMAPS_URL}/map?longitude=8.54&latitude=47.378&zoom=6" 2>&1)
REDIRECT_LOC=$(echo "$PARAM_TEST" | grep -i "location:" | sed 's/location: //' | tr -d '\r')

if echo "$REDIRECT_LOC" | grep -q "longitude"; then
    echo "   [OK] URL parameters preserved in redirect"
    echo "   Redirect: $REDIRECT_LOC"
    PARAM_SUCCESS=1
else
    echo "   [FAIL] URL parameters NOT preserved"
    echo "   Redirect: $REDIRECT_LOC"
    PARAM_SUCCESS=0
fi
echo ""

# Test 8: Logged-in user redirect to /map
if [ -f /tmp/kalamaps_cookies.txt ] && [ "$CALLBACK_SUCCESS" = "1" ]; then
    echo "8. Testing logged-in user auto-redirect from / to /map..."
    
    # Visit root page with valid token
    ROOT_RESP=$(curl -s -i -b /tmp/kalamaps_cookies.txt "${KALAMAPS_URL}/" 2>&1)
    
    # Check if server redirects to /map
    if echo "$ROOT_RESP" | grep -q "303 See Other" && echo "$ROOT_RESP" | grep -q "location: /map"; then
        echo "   [OK] Server automatically redirects logged-in users from / to /map"
        AUTOLOGIN_SUCCESS=1
    elif echo "$ROOT_RESP" | grep -q "200 OK"; then
        echo "   [FAIL] Server returned login page instead of redirecting"
        echo "   Response: $(echo "$ROOT_RESP" | head -5)"
        AUTOLOGIN_SUCCESS=0
    else
        echo "   [FAIL] Unexpected response from root page"
        echo "   Response: $(echo "$ROOT_RESP" | head -5)"
        AUTOLOGIN_SUCCESS=0
    fi
else
    echo "8. Skipping logged-in redirect test - no valid session"
    AUTOLOGIN_SUCCESS=0
fi
echo ""

# Test 9: Logout functionality
if [ -f /tmp/kalamaps_cookies.txt ]; then
    echo "7. Testing logout functionality..."
    
    # Logout
    LOGOUT_RESP=$(curl -s -i -b /tmp/kalamaps_cookies.txt -c /tmp/after_logout.txt "${KALAMAPS_URL}/auth/logout" 2>&1)
    
    if echo "$LOGOUT_RESP" | grep -q "traccar_token=; Max-Age=0"; then
        echo "   [OK] Logout clears traccar_token cookie"
        
        # Try to access protected route after logout
        MAP_AFTER=$(curl -s -i -b /tmp/after_logout.txt "${KALAMAPS_URL}/map" 2>&1)
        if echo "$MAP_AFTER" | grep -q "303"; then
            echo "   [OK] Protected route redirects after logout"
        else
            echo "   [FAIL] Protected route still accessible after logout"
        fi
    else
        echo "   [FAIL] Logout did not clear cookie properly"
    fi
else
    echo "7. Skipping logout test - no session cookie"
fi
echo ""

# Track test results
PASSED=0
FAILED=0
TOTAL=0

echo "=== Test Summary ==="

# Test 1-2: Authorization and Login
if [ ! -z "$CODE" ]; then
    echo "[OK] OIDC authorization flow"
    ((PASSED++))
else
    echo "[FAIL] OIDC authorization flow"
    ((FAILED++))
fi
((TOTAL++))

# Test 3: Token exchange
if [ ! -z "$ACCESS_TOKEN" ]; then
    echo "[OK] Token exchange"
    ((PASSED++))
else
    echo "[FAIL] Token exchange"
    ((FAILED++))
fi
((TOTAL++))

# Test 4: Bearer token authentication
if [ ! -z "$USER_SUB" ] && [ ! -z "$USER_NAME" ]; then
    echo "[OK] Bearer token authentication"
    ((PASSED++))
else
    echo "[FAIL] Bearer token authentication"
    ((FAILED++))
fi
((TOTAL++))

# Test 5: KalaMaps callback and protected routes
if [ "$CALLBACK_SUCCESS" = "1" ] && [ "$MAP_SUCCESS" = "1" ]; then
    echo "[OK] KalaMaps callback and protected routes"
    ((PASSED++))
else
    echo "[FAIL] KalaMaps callback and protected routes"
    ((FAILED++))
fi
((TOTAL++))

# Test 6: CSRF protection
if [ "$CSRF_SUCCESS" = "1" ]; then
    echo "[OK] CSRF protection (state validation)"
    ((PASSED++))
else
    echo "[FAIL] CSRF protection (state validation)"
    ((FAILED++))
fi
((TOTAL++))

# Test 7: URL parameter preservation
if [ "$PARAM_SUCCESS" = "1" ]; then
    echo "[OK] URL parameter preservation"
    ((PASSED++))
else
    echo "[FAIL] URL parameter preservation"
    ((FAILED++))
fi
((TOTAL++))

# Test 8: Logged-in user redirect
if [ "$AUTOLOGIN_SUCCESS" = "1" ]; then
    echo "[OK] Logged-in user auto-redirect to /map"
    ((PASSED++))
else
    echo "[FAIL] Logged-in user auto-redirect to /map"
    ((FAILED++))
fi
((TOTAL++))

# Test 9: Logout functionality
if echo "$LOGOUT_RESP" | grep -q "traccar_token=; Max-Age=0"; then
    echo "[OK] Logout functionality"
    ((PASSED++))
else
    echo "[FAIL] Logout functionality"
    ((FAILED++))
fi
((TOTAL++))

echo ""
echo "Results: $PASSED/$TOTAL tests passed"
if [ $FAILED -gt 0 ]; then
    echo "[WARN]  $FAILED test(s) failed - review output above"
    echo ""
    echo "=== Test Complete with Failures ==="
    exit 1
else
    echo ""
    echo "=== All Tests Passed ==="
    exit 0
fi

# Cleanup
rm -f /tmp/traccar_cookies.txt /tmp/kalamaps_cookies.txt /tmp/after_logout.txt
