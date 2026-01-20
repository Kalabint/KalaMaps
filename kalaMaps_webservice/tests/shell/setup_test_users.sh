#!/bin/bash

# Setup script to create test users for OIDC testing
# Run this once after starting a fresh Traccar instance

# Load shared library
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib_test_users.sh"

# Read configuration from .env file
ENV_FILE="$SCRIPT_DIR/../../../.env"
if [ -f "$ENV_FILE" ]; then
    set -a
    source "$ENV_FILE"
    set +a
    BASE_URL="${OIDC_ISSUER_URL:-http://localhost:27889}"
else
    BASE_URL="http://localhost:27889"
fi

echo "=== Traccar Test User Setup ==="
echo ""

# Create or verify hammer user using shared library
if ! create_or_verify_hammer_user "$BASE_URL" "/tmp/admin_setup.txt"; then
    exit 1
fi

# USER_ID is now available as HAMMER_USER_ID from the library function
USER_ID=$HAMMER_USER_ID

if [ -n "$USER_ID" ]; then
    echo ""
    
    # Create 6 devices for the hammer user via API
    echo ""
    echo "Creating 6 test devices via API..."
    
    DEVICE_IDS=()
    for i in {1..6}; do
        # Check if device already exists
        DEVICE_UNIQUE_ID="test_device_22$((i+2))"
        EXISTING_DEVICE=$(curl -s -b /tmp/admin_setup.txt "${BASE_URL}/api/devices" | grep -o "\"uniqueId\":\"${DEVICE_UNIQUE_ID}\"" | head -1)
        
        if [ -n "$EXISTING_DEVICE" ]; then
            # Device already exists, get its ID using jq for proper JSON parsing
            DEVICE_ID=$(curl -s -b /tmp/admin_setup.txt "${BASE_URL}/api/devices" | jq -r ".[] | select(.uniqueId==\"${DEVICE_UNIQUE_ID}\") | .id" 2>/dev/null)
            if [ -n "$DEVICE_ID" ] && [ "$DEVICE_ID" != "null" ]; then
                DEVICE_IDS+=($DEVICE_ID)
                echo "   [OK] Device $i already exists (ID: $DEVICE_ID)"
            else
                echo "   [ERROR] Device $i exists but couldn't get ID"
            fi
        else
            # Create new device
            DEVICE_RESPONSE=$(curl -s -b /tmp/admin_setup.txt -X POST "${BASE_URL}/api/devices" \
                -H "Content-Type: application/json" \
                -d "{\"name\":\"Test Device $i\",\"uniqueId\":\"${DEVICE_UNIQUE_ID}\",\"category\":\"default\"}" 2>&1)
            
            if echo "$DEVICE_RESPONSE" | grep -q '"id"'; then
                DEVICE_ID=$(echo "$DEVICE_RESPONSE" | grep -o '"id":[0-9]*' | head -1 | cut -d':' -f2)
                DEVICE_IDS+=($DEVICE_ID)
                echo "   [OK] Device $i created (ID: $DEVICE_ID)"
            else
                echo "   [ERROR] Failed to create device $i"
            fi
        fi
    done
    
    DB_CONTAINER="kalaMaps_postgis"
    DB_USER="kalamaps_user"
    DB_NAME="traccar_db"
    
    # Import positions from Utrecht data (80k positions) + hovering data (20k)
    echo ""
    echo "Importing position data (20k per device for 4 devices, 5th empty, 6th hovering)..."
    
    DB_CONTAINER="kalaMaps_postgis"
    DB_USER="kalamaps_user"
    DB_NAME="traccar_db"
    SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    
    if [ ${#DEVICE_IDS[@]} -eq 6 ]; then
        echo "   Loading Utrecht trace position data (80k positions)..."
        
        # Create utrecht_positions table
        docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "DROP TABLE IF EXISTS utrecht_positions;" > /dev/null 2>&1
        docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "CREATE TABLE utrecht_positions (id integer, protocol character varying(128), orig_deviceid integer, servertime timestamp without time zone, devicetime timestamp without time zone, fixtime timestamp without time zone, valid boolean, latitude double precision, longitude double precision, altitude double precision, speed double precision, course double precision, address character varying(512), attributes character varying(4000), accuracy double precision, network character varying(4000), geofenceids character varying(128), geom geometry, row_num bigint GENERATED ALWAYS AS IDENTITY);" > /dev/null 2>&1
        
        # Load data from gzipped file
        gunzip -c "$SCRIPT_DIR/utrecht_trace_80k.sql.gz" | docker exec -i $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "COPY utrecht_positions (id, protocol, orig_deviceid, servertime, devicetime, fixtime, valid, latitude, longitude, altitude, speed, course, address, attributes, accuracy, network, geofenceids, geom) FROM STDIN;" > /dev/null 2>&1
        
        # Check if data loaded
        UTRECHT_COUNT=$(docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -t -c "SELECT COUNT(*) FROM utrecht_positions;" 2>/dev/null | tr -d ' ')
        
        if [ "${UTRECHT_COUNT:-0}" -ge 80000 ]; then
            echo "   Loaded ${UTRECHT_COUNT} positions from Utrecht data"
            echo "   Distributing: 20k to devices 1-4, device 5 empty..."
            
            # Copy import script to container and execute with device IDs as parameters
            docker cp "$SCRIPT_DIR/import_utrecht_positions.sql" $DB_CONTAINER:/tmp/import_utrecht_positions.sql
            docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME \
                -v dev1=${DEVICE_IDS[0]} \
                -v dev2=${DEVICE_IDS[1]} \
                -v dev3=${DEVICE_IDS[2]} \
                -v dev4=${DEVICE_IDS[3]} \
                -v dev5=${DEVICE_IDS[4]} \
                -f /tmp/import_utrecht_positions.sql 2>&1 | tail -15
            
            # Cleanup Utrecht data
            docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "DROP TABLE IF EXISTS utrecht_positions;" > /dev/null 2>&1
            
            # Import hovering data for device 6
            echo ""
            echo "   Loading hovering position data for device 6 (20k positions)..."
            
            # Create hovering_positions table
            docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "DROP TABLE IF EXISTS hovering_positions;" > /dev/null 2>&1
            docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "CREATE TABLE hovering_positions (id integer, protocol character varying(128), orig_deviceid integer, servertime timestamp without time zone, devicetime timestamp without time zone, fixtime timestamp without time zone, valid boolean, latitude double precision, longitude double precision, altitude double precision, speed double precision, course double precision, address character varying(512), attributes character varying(4000), accuracy double precision, network character varying(4000), geofenceids character varying(128), geom_placeholder character varying(50));" > /dev/null 2>&1
            
            # Load hovering data
            gunzip -c "$SCRIPT_DIR/hovering_20k.sql.gz" | docker exec -i $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "COPY hovering_positions (id, protocol, orig_deviceid, servertime, devicetime, fixtime, valid, latitude, longitude, altitude, speed, course, address, attributes, accuracy, network, geofenceids, geom_placeholder) FROM STDIN;" > /dev/null 2>&1
            
            HOVER_COUNT=$(docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -t -c "SELECT COUNT(*) FROM hovering_positions;" 2>/dev/null | tr -d ' ')
            
            if [ "${HOVER_COUNT:-0}" -eq 20000 ]; then
                echo "   Loaded ${HOVER_COUNT} hovering positions"
                
                # Import hovering positions for device 6
                docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "INSERT INTO tc_positions (protocol, deviceid, servertime, devicetime, fixtime, valid, latitude, longitude, altitude, speed, course, address, attributes, accuracy) SELECT protocol, ${DEVICE_IDS[5]}, servertime, devicetime, fixtime, valid, latitude, longitude, altitude, speed, course, address, attributes, accuracy FROM hovering_positions;" > /dev/null 2>&1
                
                # Update device 6 status
                docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "UPDATE tc_devices d SET positionid = (SELECT id FROM tc_positions WHERE deviceid = ${DEVICE_IDS[5]} ORDER BY fixtime DESC LIMIT 1), lastupdate = (SELECT fixtime FROM tc_positions WHERE deviceid = ${DEVICE_IDS[5]} ORDER BY fixtime DESC LIMIT 1), status = 'online' WHERE d.id = ${DEVICE_IDS[5]};" > /dev/null 2>&1
                
                # Verify device 6 positions
                DEV6_COUNT=$(docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -t -c "SELECT COUNT(*) FROM tc_positions WHERE deviceid = ${DEVICE_IDS[5]};" 2>/dev/null | tr -d ' ')
                echo "   [OK] Imported hovering positions for device 6 (${DEV6_COUNT} positions)"
            fi
            
            # Cleanup hovering data
            docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "DROP TABLE IF EXISTS hovering_positions;" > /dev/null 2>&1
            
            # Verify all positions
            POS_COUNT=$(docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -t -c "SELECT COUNT(*) FROM tc_positions WHERE deviceid IN (${DEVICE_IDS[0]},${DEVICE_IDS[1]},${DEVICE_IDS[2]},${DEVICE_IDS[3]},${DEVICE_IDS[4]},${DEVICE_IDS[5]});" 2>/dev/null | tr -d ' ')
            echo "   [OK] Total imported: $POS_COUNT positions"
        else
            echo "   [WARN] Failed to load Utrecht position data (got ${UTRECHT_COUNT:-0} rows, expected 80000)"
        fi
        
        # Cleanup
        docker exec $DB_CONTAINER rm -f /tmp/import_utrecht_positions.sql 2>/dev/null
    else
        echo "   [WARN] Not all devices created, skipping position import"
    fi
    
    echo ""
    echo "=== Setup Complete ==="
    echo "Test user created:"
    echo "  - ${_HAMMER_EMAIL}:${_HAMMER_PASSWORD} (administrator)"
    echo "  - 6 devices created:"
    echo "    • Devices 1-4: 20k positions each (Utrecht trace)"
    echo "    • Device 5: Empty (no positions)"
    echo "    • Device 6: 20k hovering positions (central point with outliers)"
    echo "  - Total: 100,000 positions imported"
else
    echo "[ERROR] Hammer user login failed"
    echo "$HAMMER_LOGIN" | head -20
fi

rm -f /tmp/admin_setup.txt
