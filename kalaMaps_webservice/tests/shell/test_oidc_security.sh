#!/bin/bash

# OIDC Security Test Suite
# Tests for common OIDC login and redirect vulnerabilities

# Read configuration from .env file
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/../../../.env"
if [ -f "$ENV_FILE" ]; then
    set -a
    source "$ENV_FILE"
    set +a
    BASE_URL="${OIDC_ISSUER_URL:-http://localhost:27889}"
else
    BASE_URL="http://localhost:27889"
fi
KALAMAPS_URL="http://localhost:27155"
CLIENT_ID="kalamaps"
CLIENT_SECRET="kalamaps_secret_change_in_production"

echo "=== OIDC Security Test Suite ==="
echo ""

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

PASSED=0
FAILED=0
WARNINGS=0

test_result() {
    local test_name="$1"
    local result="$2"
    local message="$3"
    
    if [ "$result" = "PASS" ]; then
        echo -e "${GREEN}✓ PASS${NC}: $test_name"
        [ -n "$message" ] && echo "  → $message"
        ((PASSED++))
    elif [ "$result" = "FAIL" ]; then
        echo -e "${RED}✗ FAIL${NC}: $test_name"
        [ -n "$message" ] && echo "  → $message"
        ((FAILED++))
    else
        echo -e "${YELLOW}⚠ WARN${NC}: $test_name"
        [ -n "$message" ] && echo "  → $message"
        ((WARNINGS++))
    fi
}

# Test 1: Open Redirect - Malicious External URL
echo "Test 1: Open Redirect Protection - External URL"
RESPONSE=$(curl -s -i "${BASE_URL}/api/oidc/authorize?client_id=${CLIENT_ID}&redirect_uri=http://evil.com&response_type=code&return=http://evil.com/steal" || true)
if echo "$RESPONSE" | grep -q "evil.com"; then
    test_result "Open Redirect - External URL" "FAIL" "System allows redirect to external domain"
else
    test_result "Open Redirect - External URL" "PASS" "External redirects blocked"
fi
echo ""

# Test 2: Open Redirect - JavaScript Protocol
echo "Test 2: Open Redirect Protection - JavaScript Protocol"
RESPONSE=$(curl -s -i "${BASE_URL}/?return=javascript:alert('XSS')" || true)
if echo "$RESPONSE" | grep -q "javascript:"; then
    test_result "JavaScript Protocol Injection" "FAIL" "JavaScript protocol not sanitized"
else
    test_result "JavaScript Protocol Injection" "PASS" "JavaScript protocol blocked"
fi
echo ""

# Test 3: Session Security - HttpOnly Cookie Flag
echo "Test 3: Session Cookie Security - HttpOnly Flag"
RESPONSE=$(curl -s -i -X POST "${BASE_URL}/api/session" \
    -H "Content-Type: application/x-www-form-urlencoded" \
    -d "email=hammer&password=hammer" || true)
    
if echo "$RESPONSE" | grep -i "set-cookie" | grep -i "httponly"; then
    test_result "HttpOnly Cookie Flag" "PASS" "Session cookies have HttpOnly flag"
else
    test_result "HttpOnly Cookie Flag" "FAIL" "Session cookies missing HttpOnly flag"
fi
echo ""

# Test 4: Session Security - Secure Cookie Flag (for HTTPS)
echo "Test 4: Session Cookie Security - Secure Flag"
if echo "$RESPONSE" | grep -i "set-cookie" | grep -i "secure"; then
    test_result "Secure Cookie Flag" "PASS" "Session cookies have Secure flag"
else
    test_result "Secure Cookie Flag" "WARN" "Session cookies missing Secure flag (expected for HTTP)"
fi
echo ""

# Test 5: Parameter Pollution - Multiple Return Parameters
echo "Test 5: Parameter Pollution Protection"
RESPONSE=$(curl -s -i "${BASE_URL}/?return=/api/oidc/authorize&return=http://evil.com" || true)
# Check if only the first or last parameter is used, or if it's rejected
if echo "$RESPONSE" | grep -q "evil.com"; then
    test_result "Parameter Pollution" "FAIL" "Multiple return parameters not handled securely"
else
    test_result "Parameter Pollution" "PASS" "Parameter pollution handled correctly"
fi
echo ""

# Test 6: CSRF Token Validation
echo "Test 6: CSRF Protection - State Parameter"
# First, get authorization without state parameter
RESPONSE1=$(curl -s -i "${BASE_URL}/api/oidc/authorize?client_id=${CLIENT_ID}&redirect_uri=${KALAMAPS_URL}/auth/callback&response_type=code" || true)

# Check if state parameter is enforced or recommended
if echo "$RESPONSE1" | grep -qi "state"; then
    test_result "CSRF State Parameter" "PASS" "State parameter validation present"
else
    test_result "CSRF State Parameter" "WARN" "State parameter not enforced (OIDC best practice)"
fi
echo ""

# Test 7: Return URL Path Traversal
echo "Test 7: Path Traversal in Return URL"
RESPONSE=$(curl -s -i "${BASE_URL}/?return=/../../../etc/passwd" || true)
if echo "$RESPONSE" | grep -q "passwd"; then
    test_result "Path Traversal" "FAIL" "Path traversal not prevented"
else
    test_result "Path Traversal" "PASS" "Path traversal blocked"
fi
echo ""

# Test 8: Session Fixation
echo "Test 8: Session Fixation Protection"
# Get a session ID before login
SESSION1=$(curl -s -i "${BASE_URL}/" | grep -i "set-cookie" | grep -o "JSESSIONID=[^;]*" | head -1 || true)

# Login with that session
if [ -n "$SESSION1" ]; then
    RESPONSE=$(curl -s -i -X POST "${BASE_URL}/api/session" \
        -H "Content-Type: application/x-www-form-urlencoded" \
        -H "Cookie: $SESSION1" \
        -d "email=hammer&password=hammer" || true)
    
    SESSION2=$(echo "$RESPONSE" | grep -i "set-cookie" | grep -o "JSESSIONID=[^;]*" | head -1 || true)
    
    if [ "$SESSION1" != "$SESSION2" ] && [ -n "$SESSION2" ]; then
        test_result "Session Fixation" "PASS" "Session ID regenerated after login"
    else
        test_result "Session Fixation" "FAIL" "Session ID not regenerated (fixation risk)"
    fi
else
    test_result "Session Fixation" "WARN" "Could not test - no session obtained"
fi
echo ""

# Test 9: Return URL Whitelist Validation
echo "Test 9: Return URL Whitelist Validation"
# Test internal path (should be allowed)
RESPONSE_INTERNAL=$(curl -s -i "${BASE_URL}/?return=/api/oidc/authorize" || true)
# Test external URL (should be blocked)
RESPONSE_EXTERNAL=$(curl -s -i "${BASE_URL}/?return=http://external.com/path" || true)

if echo "$RESPONSE_EXTERNAL" | grep -q "external.com"; then
    test_result "Return URL Whitelist" "FAIL" "External URLs not filtered"
else
    test_result "Return URL Whitelist" "PASS" "Return URL whitelist enforced"
fi
echo ""

# Test 10: SQL Injection in Return Parameter
echo "Test 10: SQL Injection Protection"
RESPONSE=$(curl -s -i "${BASE_URL}/?return=' OR '1'='1" || true)
if echo "$RESPONSE" | grep -qi "error\|exception\|sql"; then
    test_result "SQL Injection" "FAIL" "SQL injection may be possible"
else
    test_result "SQL Injection" "PASS" "SQL injection blocked"
fi
echo ""

# Test 11: XSS in Return Parameter
echo "Test 11: XSS Protection in Return Parameter"
RESPONSE=$(curl -s -i "${BASE_URL}/?return=<script>alert('XSS')</script>" || true)
if echo "$RESPONSE" | grep -q "<script>"; then
    test_result "XSS Protection" "FAIL" "XSS payload not sanitized"
else
    test_result "XSS Protection" "PASS" "XSS payload sanitized"
fi
echo ""

# Test 12: Rate Limiting on Login Endpoint
echo "Test 12: Rate Limiting on Login Attempts"
FAIL_COUNT=0
for i in {1..10}; do
    RESPONSE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "${BASE_URL}/api/session" \
        -H "Content-Type: application/x-www-form-urlencoded" \
        -d "email=invalid&password=invalid" || true)
    
    if [ "$RESPONSE" = "429" ]; then
        test_result "Rate Limiting" "PASS" "Rate limiting active after $i attempts"
        break
    fi
    ((FAIL_COUNT++))
done

if [ $FAIL_COUNT -eq 10 ]; then
    test_result "Rate Limiting" "WARN" "No rate limiting detected after 10 failed attempts"
fi
echo ""

# Test 13: OIDC Redirect URI Validation
echo "Test 13: OIDC Redirect URI Validation"
# Try to use a redirect_uri that doesn't match registered client
RESPONSE=$(curl -s -i "${BASE_URL}/api/oidc/authorize?client_id=${CLIENT_ID}&redirect_uri=http://evil.com/callback&response_type=code" || true)

if echo "$RESPONSE" | grep -q "evil.com"; then
    test_result "Redirect URI Validation" "FAIL" "Unregistered redirect_uri accepted"
else
    test_result "Redirect URI Validation" "PASS" "Redirect URI validation enforced"
fi
echo ""

# Test 14: Token Replay Attack
echo "Test 14: Authorization Code Replay Protection"
# This test requires a full OIDC flow - simplified version
test_result "Token Replay Protection" "WARN" "Manual testing required for full OIDC flow"
echo ""

# MVT Endpoint Security Tests
echo "=== MVT Endpoint Security Tests ==="
echo ""

# Test 15: MVT endpoint without authentication
echo "Test 15: MVT Endpoint - No Authentication"
RESPONSE=$(curl -s -i "${KALAMAPS_URL}/api/v1/mvt/10/512/512.mvt" || true)
if echo "$RESPONSE" | grep -q "HTTP/[0-9.]* 401\|HTTP/[0-9.]* 403\|HTTP/[0-9.]* 303"; then
    test_result "MVT - No Authentication" "PASS" "Unauthenticated requests blocked"
else
    test_result "MVT - No Authentication" "FAIL" "Endpoint accessible without authentication"
fi
echo ""

# Test 16: MVT endpoint with invalid token
echo "Test 16: MVT Endpoint - Invalid Token"
RESPONSE=$(curl -s -i -H "Cookie: traccar_token=invalid_token_12345" "${KALAMAPS_URL}/api/v1/mvt/10/512/512.mvt" || true)
if echo "$RESPONSE" | grep -q "HTTP/[0-9.]* 401\|HTTP/[0-9.]* 403\|HTTP/[0-9.]* 303"; then
    test_result "MVT - Invalid Token" "PASS" "Invalid tokens rejected"
else
    test_result "MVT - Invalid Token" "FAIL" "Invalid token accepted"
fi
echo ""

# Test 17: MVT endpoint - Path Traversal
echo "Test 17: MVT Endpoint - Path Traversal Attack"
RESPONSE=$(curl -s -i "${KALAMAPS_URL}/api/v1/mvt/../../../etc/passwd" || true)
if echo "$RESPONSE" | grep -q "HTTP/[0-9.]* 400\|HTTP/[0-9.]* 404\|HTTP/[0-9.]* 401\|HTTP/[0-9.]* 403"; then
    test_result "MVT - Path Traversal" "PASS" "Path traversal blocked"
else
    test_result "MVT - Path Traversal" "FAIL" "Path traversal possible"
fi
echo ""

# Test 18: MVT endpoint - Invalid coordinates
echo "Test 18: MVT Endpoint - Invalid Coordinates"
RESPONSE=$(curl -s -i "${KALAMAPS_URL}/api/v1/mvt/999999/999999/999999.mvt" || true)
if echo "$RESPONSE" | grep -q "HTTP/[0-9.]* 400\|HTTP/[0-9.]* 404\|HTTP/[0-9.]* 401\|HTTP/[0-9.]* 403"; then
    test_result "MVT - Invalid Coordinates" "PASS" "Invalid coordinates handled"
else
    test_result "MVT - Invalid Coordinates" "WARN" "May need coordinate validation"
fi
echo ""

# Test 19: MVT endpoint - SQL Injection attempt
echo "Test 19: MVT Endpoint - SQL Injection"
RESPONSE=$(curl -s -i "${KALAMAPS_URL}/api/v1/mvt/10/512/512.mvt?device_id=1'%20OR%20'1'='1" || true)
if echo "$RESPONSE" | grep -q "HTTP/[0-9.]* 400\|HTTP/[0-9.]* 401\|HTTP/[0-9.]* 403"; then
    test_result "MVT - SQL Injection" "PASS" "SQL injection blocked"
else
    test_result "MVT - SQL Injection" "WARN" "Check SQL injection protection"
fi
echo ""

# Test 20: MVT endpoint - XSS in parameters
echo "Test 20: MVT Endpoint - XSS in Parameters"
RESPONSE=$(curl -s -i "${KALAMAPS_URL}/api/v1/mvt/10/512/512.mvt?layer=%3Cscript%3Ealert(1)%3C/script%3E" || true)
if echo "$RESPONSE" | grep -q "HTTP/[0-9.]* 400\|HTTP/[0-9.]* 401\|HTTP/[0-9.]* 403"; then
    test_result "MVT - XSS in Parameters" "PASS" "XSS attempts blocked"
else
    test_result "MVT - XSS in Parameters" "WARN" "Check XSS protection"
fi
echo ""

# Summary
echo "================================"
echo "Security Test Summary"
echo "================================"
echo -e "${GREEN}Passed:${NC} $PASSED"
echo -e "${RED}Failed:${NC} $FAILED"
echo -e "${YELLOW}Warnings:${NC} $WARNINGS"
echo ""

if [ $FAILED -gt 0 ]; then
    echo -e "${RED}SECURITY ISSUES DETECTED${NC}"
    echo "Please review failed tests and implement fixes"
    exit 1
elif [ $WARNINGS -gt 0 ]; then
    echo -e "${YELLOW}SECURITY WARNINGS PRESENT${NC}"
    echo "Review warnings and consider implementing additional protections"
    exit 0
else
    echo -e "${GREEN}ALL SECURITY TESTS PASSED${NC}"
    exit 0
fi
