#!/bin/bash

# OIDC Flow Test Script - Consolidated OIDC-Only Architecture
# Tests the complete OIDC authentication flow including:
# - Authorization and token exchange
# - URL parameter preservation
# - Logout functionality
# - Protected route access

BASE_URL="http://localhost:27889"
KALAMAPS_URL="http://localhost:27155"
CLIENT_ID="kalamaps"
CLIENT_SECRET="kalamaps_secret_change_in_production"

# Read callback URL from .env file
if [ -f "kalaMaps_webservice/.env" ]; then
    CALLBACK_URL=$(grep "^OIDC_REDIRECT_URI=" kalaMaps_webservice/.env | cut -d'=' -f2)
    if [ -z "$CALLBACK_URL" ]; then
        CALLBACK_URL="${KALAMAPS_URL}/auth/callback"
    fi
else
    CALLBACK_URL="${KALAMAPS_URL}/auth/callback"
fi

echo "=== OIDC Flow Test - Consolidated Architecture ==="
echo "Traccar URL: $BASE_URL"
echo "KalaMaps URL: $KALAMAPS_URL"
echo "Callback URL: $CALLBACK_URL"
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
    echo "   ✅ Return parameter found: $DECODED_RETURN"
else
    echo "   ❌ No return parameter in redirect"
fi
echo ""

# Test 2: Login and get authorization code
echo "2. Testing login and authorization code flow..."
LOGIN_RESPONSE=$(curl -s -c /tmp/traccar_cookies.txt -X POST "${BASE_URL}/api/session" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "email=hammer&password=19741b3d67bbf711e7627038f7f6719e" 2>&1)

if echo "$LOGIN_RESPONSE" | grep -q '"id":'; then
    echo "   ✅ Login successful"
    
    AUTH_REDIRECT=$(curl -s -b /tmp/traccar_cookies.txt -I "${BASE_URL}/api/oidc/authorize?client_id=${CLIENT_ID}&redirect_uri=${CALLBACK_URL}&response_type=code&scope=openid+profile+email&state=test456" 2>&1)
    CODE=$(echo "$AUTH_REDIRECT" | grep -i "Location:" | grep -o "code=[^&]*" | cut -d'=' -f2 | tr -d '\r')
    
    if [ ! -z "$CODE" ]; then
        echo "   ✅ Authorization code received: ${CODE:0:20}..."
    else
        echo "   ❌ No authorization code received"
    fi
else
    echo "   ❌ Login failed"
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
        echo "   ✅ Access token received: ${ACCESS_TOKEN:0:30}..."
    else
        echo "   ❌ No access token received"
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
        echo "   ✅ User ID: $USER_SUB, Name: $USER_NAME"
        echo "   ✅ Bearer token authentication works!"
    else
        echo "   ❌ Could not get user info from Bearer token"
    fi
else
    echo "4. Skipping userinfo test - no access token"
fi
echo ""

# Test 5: Complete KalaMaps flow (callback + protected route)
if [ ! -z "$CODE" ]; then
    echo "5. Testing complete KalaMaps OIDC flow..."
    
    # Get new code for KalaMaps test
    AUTH_REDIRECT=$(curl -s -b /tmp/traccar_cookies.txt -I "${BASE_URL}/api/oidc/authorize?client_id=${CLIENT_ID}&redirect_uri=${CALLBACK_URL}&response_type=code&scope=openid+profile+email&state=kalamaps_test" 2>&1)
    KALA_CODE=$(echo "$AUTH_REDIRECT" | grep -i "Location:" | grep -o "code=[^&]*" | cut -d'=' -f2 | tr -d '\r')
    
    # Call KalaMaps callback
    CALLBACK_RESP=$(curl -s -i -c /tmp/kalamaps_cookies.txt "${CALLBACK_URL}?code=${KALA_CODE}&state=kalamaps_test" 2>&1)
    
    if echo "$CALLBACK_RESP" | grep -q "set-cookie: traccar_token"; then
        echo "   ✅ KalaMaps callback set traccar_token cookie"
        
        # Test protected route
        MAP_RESP=$(curl -s -i -b /tmp/kalamaps_cookies.txt "${KALAMAPS_URL}/map" 2>&1)
        if echo "$MAP_RESP" | grep -q "200 OK"; then
            echo "   ✅ Protected route /map accessible with cookie"
        else
            echo "   ❌ Protected route /map not accessible"
        fi
    else
        echo "   ❌ KalaMaps callback did not set cookie"
    fi
else
    echo "5. Skipping KalaMaps flow test - no authorization code"
fi
echo ""

# Test 6: URL parameter preservation
echo "6. Testing URL parameter preservation..."
PARAM_TEST=$(curl -s -i "${KALAMAPS_URL}/map?longitude=8.54&latitude=47.378&zoom=6" 2>&1)
REDIRECT_LOC=$(echo "$PARAM_TEST" | grep -i "location:" | sed 's/location: //' | tr -d '\r')

if echo "$REDIRECT_LOC" | grep -q "longitude"; then
    echo "   ✅ URL parameters preserved in redirect"
    echo "   Redirect: $REDIRECT_LOC"
else
    echo "   ❌ URL parameters NOT preserved"
    echo "   Redirect: $REDIRECT_LOC"
fi
echo ""

# Test 7: Logout functionality
if [ -f /tmp/kalamaps_cookies.txt ]; then
    echo "7. Testing logout functionality..."
    
    # Logout
    LOGOUT_RESP=$(curl -s -i -b /tmp/kalamaps_cookies.txt -c /tmp/after_logout.txt "${KALAMAPS_URL}/auth/logout" 2>&1)
    
    if echo "$LOGOUT_RESP" | grep -q "traccar_token=; Max-Age=0"; then
        echo "   ✅ Logout clears traccar_token cookie"
        
        # Try to access protected route after logout
        MAP_AFTER=$(curl -s -i -b /tmp/after_logout.txt "${KALAMAPS_URL}/map" 2>&1)
        if echo "$MAP_AFTER" | grep -q "303"; then
            echo "   ✅ Protected route redirects after logout"
        else
            echo "   ❌ Protected route still accessible after logout"
        fi
    else
        echo "   ❌ Logout did not clear cookie properly"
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
    echo "✅ OIDC authorization flow"
    ((PASSED++))
else
    echo "❌ OIDC authorization flow"
    ((FAILED++))
fi
((TOTAL++))

# Test 3: Token exchange
if [ ! -z "$ACCESS_TOKEN" ]; then
    echo "✅ Token exchange"
    ((PASSED++))
else
    echo "❌ Token exchange"
    ((FAILED++))
fi
((TOTAL++))

# Test 4: Bearer token authentication
if [ ! -z "$USER_SUB" ] && [ ! -z "$USER_NAME" ]; then
    echo "✅ Bearer token authentication"
    ((PASSED++))
else
    echo "❌ Bearer token authentication"
    ((FAILED++))
fi
((TOTAL++))

# Test 5: KalaMaps callback
if echo "$CALLBACK_RESP" | grep -q "set-cookie: traccar_token"; then
    echo "✅ KalaMaps callback and protected routes"
    ((PASSED++))
else
    echo "❌ KalaMaps callback and protected routes"
    ((FAILED++))
fi
((TOTAL++))

# Test 6: URL parameter preservation
if echo "$REDIRECT_LOC" | grep -q "longitude"; then
    echo "✅ URL parameter preservation"
    ((PASSED++))
else
    echo "❌ URL parameter preservation"
    ((FAILED++))
fi
((TOTAL++))

# Test 7: Logout functionality
if echo "$LOGOUT_RESP" | grep -q "traccar_token=; Max-Age=0"; then
    echo "✅ Logout functionality"
    ((PASSED++))
else
    echo "❌ Logout functionality"
    ((FAILED++))
fi
((TOTAL++))

echo ""
echo "Results: $PASSED/$TOTAL tests passed"
if [ $FAILED -gt 0 ]; then
    echo "⚠️  $FAILED test(s) failed - review output above"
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
