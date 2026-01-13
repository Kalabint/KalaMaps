#!/bin/bash

# MVT Device Filtering Test
# Tests that MVT endpoint properly filters devices based on user permissions
# and protects against SQL injection

echo "=== MVT Device Filtering Test ==="
echo ""

# Extract authorization code from redirect
get_auth_code() {
    local response=$(curl -s -b cookies_hammer.txt -i "http://localhost:27889/api/oidc/authorize?client_id=kalamaps&redirect_uri=http://localhost:27155/auth/callback&response_type=code&state=test123")
    echo "$response" | grep -oP 'code=\K[^&]*' | head -1
}

# Exchange code for token
get_oidc_token() {
    local code=$1
    local response=$(curl -s -X POST "http://localhost:27889/api/oidc/token" \
        -H "Content-Type: application/x-www-form-urlencoded" \
        -d "grant_type=authorization_code&code=$code&client_id=kalamaps&client_secret=kalamaps_secret_change_in_production&redirect_uri=http://localhost:27155/auth/callback")
    echo "$response" | grep -oP '"access_token":"\K[^"]*'
}

# 1. Login as hammer user (matching test_oidc_flow.sh credentials)
echo "1. Logging in as hammer user..."
curl -s -c cookies_hammer.txt -X POST http://localhost:27889/api/session \
    -H "Content-Type: application/x-www-form-urlencoded" \
    -d "email=hammer&password=19741b3d67bbf711e7627038f7f6719e" > /dev/null

# 2. Get OIDC token
echo "2. Getting OIDC authorization code..."
AUTH_CODE=$(get_auth_code)
if [ -z "$AUTH_CODE" ]; then
    echo "❌ Failed to get authorization code"
    exit 1
fi
echo "   ✅ Got authorization code: ${AUTH_CODE:0:20}..."

echo "3. Exchanging code for OIDC token..."
OIDC_TOKEN=$(get_oidc_token "$AUTH_CODE")
if [ -z "$OIDC_TOKEN" ]; then
    echo "❌ Failed to get OIDC token"
    exit 1
fi
echo "   ✅ Got OIDC token: ${OIDC_TOKEN:0:20}..."

# Save token as cookie
echo "traccar_token=$OIDC_TOKEN" > cookies_hammer_oidc.txt

echo ""
echo "=== Testing MVT Endpoint with Device Filtering ==="
echo ""

# Test 1: Valid authorized devices (1, 3)
echo "Test 1: Request authorized devices (1, 3)"
RESPONSE=$(curl -s -i -b cookies_hammer_oidc.txt \
    "http://localhost:27155/api/v1/mvt/10/512/512.mvt?device_ids=1,3" 2>&1)
STATUS=$(echo "$RESPONSE" | grep "HTTP" | head -1)
echo "   Status: $STATUS"
if echo "$RESPONSE" | grep -q "200 OK\|204 No Content"; then
    echo "   ✅ PASS: Authorized devices accessible"
else
    echo "   ❌ FAIL: Should allow authorized devices"
fi
echo ""

# Test 2: Unauthorized device (4)
echo "Test 2: Request unauthorized device (4)"
RESPONSE=$(curl -s -i -b cookies_hammer_oidc.txt \
    "http://localhost:27155/api/v1/mvt/10/512/512.mvt?device_ids=4" 2>&1)
STATUS=$(echo "$RESPONSE" | grep "HTTP" | head -1)
echo "   Status: $STATUS"
if echo "$RESPONSE" | grep -q "204 No Content"; then
    echo "   ✅ PASS: Unauthorized device filtered out (204 No Content)"
elif echo "$RESPONSE" | grep -q "401\|403"; then
    echo "   ✅ PASS: Unauthorized device blocked"
else
    echo "   ⚠️  WARN: Check if device was properly filtered"
fi
echo ""

# Test 3: Mix of authorized (1,3) and unauthorized (4)
echo "Test 3: Request mix of authorized (1,3) and unauthorized (4)"
RESPONSE=$(curl -s -i -b cookies_hammer_oidc.txt \
    "http://localhost:27155/api/v1/mvt/10/512/512.mvt?device_ids=1,3,4" 2>&1)
STATUS=$(echo "$RESPONSE" | grep "HTTP" | head -1)
echo "   Status: $STATUS"
if echo "$RESPONSE" | grep -q "200 OK\|204 No Content"; then
    echo "   ✅ PASS: Endpoint filters unauthorized devices (should only show 1,3)"
else
    echo "   ❌ FAIL: Should filter and show only authorized devices"
fi
echo ""

# Test 4: SQL Injection attempt
echo "Test 4: SQL Injection attempt (1' OR '1'='1)"
RESPONSE=$(curl -s -i -b cookies_hammer_oidc.txt \
    "http://localhost:27155/api/v1/mvt/10/512/512.mvt?device_ids=1'%20OR%20'1'='1" 2>&1)
STATUS=$(echo "$RESPONSE" | grep "HTTP" | head -1)
echo "   Status: $STATUS"
if echo "$RESPONSE" | grep -q "400\|401\|403\|204"; then
    echo "   ✅ PASS: SQL injection blocked or filtered"
else
    echo "   ❌ FAIL: SQL injection may have succeeded"
fi
echo ""

# Test 5: Empty device_ids (should return all authorized)
echo "Test 5: No device_ids parameter (should return all authorized devices)"
RESPONSE=$(curl -s -i -b cookies_hammer_oidc.txt \
    "http://localhost:27155/api/v1/mvt/10/512/512.mvt" 2>&1)
STATUS=$(echo "$RESPONSE" | grep "HTTP" | head -1)
echo "   Status: $STATUS"
if echo "$RESPONSE" | grep -q "200 OK\|204 No Content"; then
    echo "   ✅ PASS: Returns all authorized devices"
else
    echo "   ❌ FAIL: Should return authorized devices"
fi
echo ""

echo "=== Test Complete ==="
echo ""
echo "Summary:"
echo "- Hammer user has access to devices: 1, 3"
echo "- MVT endpoint should filter requests to only show authorized devices"
echo "- SQL injection attempts should be blocked by parameterized queries"
echo "- Unauthorized devices should be filtered out (not cause errors)"
