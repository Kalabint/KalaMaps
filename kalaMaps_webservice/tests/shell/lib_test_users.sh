#!/bin/bash

# Shared library for test user management
# Source this file in other scripts: source "$(dirname "$0")/lib_test_users.sh"

# Hammer user credentials.
# The password is not hardcoded here. It is generated on first use and cached
# in .hammer_password, because the same value must come back on later runs to
# log into an already-created hammer user.
# Override with KM_TEST_PASSWORD to point the tests at an existing instance.
_HAMMER_EMAIL="hammer"
_HAMMER_PW_FILE="${KM_TEST_PW_FILE:-${BASH_SOURCE[0]%/*}/.hammer_password}"
if [ -n "${KM_TEST_PASSWORD:-}" ]; then
    _HAMMER_PASSWORD="$KM_TEST_PASSWORD"
elif [ -s "$_HAMMER_PW_FILE" ]; then
    _HAMMER_PASSWORD="$(cat "$_HAMMER_PW_FILE")"
else
    _HAMMER_PASSWORD="$(LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 20)"
    (umask 077; printf '%s' "$_HAMMER_PASSWORD" > "$_HAMMER_PW_FILE")
    echo "[INFO] generated a new hammer password -> $_HAMMER_PW_FILE"
fi

# Create or verify hammer test user
# Usage: create_or_verify_hammer_user [base_url]
# Returns: 0 on success, 1 on failure
# Sets: HAMMER_USER_ID (global variable with user ID)
create_or_verify_hammer_user() {
    local BASE_URL="${1:-http://localhost:27889}"
    local COOKIE_FILE="${2:-/tmp/hammer_session.txt}"
    
    # Wait for Traccar to be ready
    echo "Waiting for Traccar to start..."
    for i in {1..30}; do
        if curl -s "${BASE_URL}/api/server" > /dev/null 2>&1; then
            echo "[OK] Traccar is ready"
            break
        fi
        sleep 1
    done
    
    # Check if server is in newServer mode
    SERVER_INFO=$(curl -s "${BASE_URL}/api/server" 2>&1)
    if ! echo "$SERVER_INFO" | grep -q '"newServer":true'; then
        echo "[WARN] Server is not in newServer mode. Users may already exist."
        echo "   Checking if test user exists..."
        
        # Try to login as hammer to verify credentials
        echo "Verifying hammer user credentials..."
        HAMMER_CHECK=$(curl -s -c "$COOKIE_FILE" -X POST "${BASE_URL}/api/session" \
            -H "Content-Type: application/x-www-form-urlencoded" \
            -d "email=${_HAMMER_EMAIL}&password=${_HAMMER_PASSWORD}" 2>&1)
        
        if echo "$HAMMER_CHECK" | grep -q '"id"'; then
            echo "[OK] Hammer user verified with correct password"
            
            # Extract user ID
            HAMMER_USER_ID=$(echo "$HAMMER_CHECK" | grep -o '"id":[0-9]*' | head -1 | cut -d':' -f2)
            echo "   User ID: $HAMMER_USER_ID"
            return 0
        else
            echo "[ERROR] Cannot proceed - server not in newServer mode and hammer login failed"
            echo "   Password may be incorrect or user doesn't exist"
            echo "   Please reset the Traccar database or create users manually"
            return 1
        fi
    fi
    
    # Register hammer as first user via web UI (becomes admin automatically)
    echo ""
    echo "Creating hammer user via registration..."
    REGISTER_RESPONSE=$(curl -s -i -X POST "${BASE_URL}/api/users" \
        -H "Content-Type: application/json" \
        -d "{\"name\":\"Hammer User\",\"email\":\"${_HAMMER_EMAIL}\",\"password\":\"${_HAMMER_PASSWORD}\"}" 2>&1)
    
    if echo "$REGISTER_RESPONSE" | grep -q "200 OK\|201"; then
        echo "[OK] Hammer user created"
        sleep 2
    else
        echo "[WARN] Hammer creation response:"
        echo "$REGISTER_RESPONSE" | head -20
    fi
    
    # Verify hammer user can login
    echo ""
    echo "Verifying hammer user..."
    HAMMER_LOGIN=$(curl -s -c "$COOKIE_FILE" -X POST "${BASE_URL}/api/session" \
        -H "Content-Type: application/x-www-form-urlencoded" \
        -d "email=${_HAMMER_EMAIL}&password=${_HAMMER_PASSWORD}" 2>&1)
    
    if echo "$HAMMER_LOGIN" | grep -q '"id"'; then
        echo "[OK] Hammer user login successful"
        
        # Extract user ID from login response
        HAMMER_USER_ID=$(echo "$HAMMER_LOGIN" | grep -o '"id":[0-9]*' | head -1 | cut -d':' -f2)
        echo "   User ID: $HAMMER_USER_ID"
        return 0
    else
        echo "[ERROR] Hammer user login failed"
        echo "$HAMMER_LOGIN" | head -20
        return 1
    fi
}
