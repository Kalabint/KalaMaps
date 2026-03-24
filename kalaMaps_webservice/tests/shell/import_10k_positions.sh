#!/bin/bash

# Script to import 10k positions from a Traccar dump directly into tc_positions
# Maps old device IDs to test device IDs (1-5)

DB_CONTAINER="kalaMaps_postgis"
DB_USER="kalamaps_user"
DB_NAME="traccar_db"

echo "=== Importing 10k Positions from traccar_dump ==="
echo ""

echo "1. Extracting 10k INSERT statements from dump..."
docker exec $DB_CONTAINER bash -c "pg_restore -U $DB_USER -d $DB_NAME -t temp_tc_positions_sept_24 --data-only /tmp/traccar_dump 2>&1" | \
    grep "^INSERT INTO" | \
    head -10000 > /tmp/positions_10k.sql

LINE_COUNT=$(wc -l < /tmp/positions_10k.sql)
echo "   Extracted $LINE_COUNT INSERT statements"
echo ""

echo "2. Transforming INSERT statements to use tc_positions and map device IDs..."
# Replace table name and map device IDs
sed -i 's/public\.temp_tc_positions_sept_24/tc_positions/g' /tmp/positions_10k.sql

# Remove the id column from INSERT (let it auto-generate)
sed -i 's/INSERT INTO tc_positions (id, /INSERT INTO tc_positions (/g' /tmp/positions_10k.sql
sed -i 's/VALUES ([0-9]*, /VALUES (/g' /tmp/positions_10k.sql

echo "   [OK] Transformed SQL"
echo ""

echo "3. Clearing existing positions..."
docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "DELETE FROM tc_positions;" > /dev/null
echo "   [OK] Cleared"
echo ""

echo "4. Importing positions (this may take a minute)..."
# Copy SQL file to container
docker cp /tmp/positions_10k.sql $DB_CONTAINER:/tmp/positions_10k.sql

# Execute in batches of 1000 to avoid memory issues
TOTAL_LINES=$LINE_COUNT
BATCH_SIZE=1000
BATCHES=$(( (TOTAL_LINES + BATCH_SIZE - 1) / BATCH_SIZE ))

for batch in $(seq 1 $BATCHES); do
    START=$(( (batch - 1) * BATCH_SIZE + 1 ))
    END=$(( batch * BATCH_SIZE ))
    
    # Extract batch
    sed -n "${START},${END}p" /tmp/positions_10k.sql > /tmp/batch_${batch}.sql
    
    # Copy and execute batch
    docker cp /tmp/batch_${batch}.sql $DB_CONTAINER:/tmp/batch.sql
    docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -f /tmp/batch.sql > /dev/null 2>&1
    
    if [ $? -eq 0 ]; then
        PROGRESS=$(( batch * 100 / BATCHES ))
        echo -ne "   Progress: $PROGRESS% ($((batch * BATCH_SIZE))/$TOTAL_LINES)\r"
    else
        echo ""
        echo "   [WARN]  Batch $batch had errors (continuing...)"
    fi
    
    rm -f /tmp/batch_${batch}.sql
done

echo ""
echo "   [OK] Import complete"
echo ""

echo "5. Mapping device IDs to test devices (1-5)..."
docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME << 'EOF'
-- Update device IDs to map to test devices 1-5
UPDATE tc_positions 
SET deviceid = CASE 
    WHEN deviceid % 5 = 0 THEN 5
    ELSE deviceid % 5
END
WHERE deviceid NOT IN (1,2,3,4,5);
EOF

echo "   [OK] Device IDs mapped"
echo ""

echo "6. Verifying imported positions..."
FINAL_COUNT=$(docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -t -c "SELECT COUNT(*) FROM tc_positions;" 2>/dev/null | tr -d ' ')
echo "   Total positions: $FINAL_COUNT"
echo ""

echo "7. Position distribution by device:"
docker exec $DB_CONTAINER psql -U $DB_USER -d $DB_NAME -c "
SELECT 
    d.id, 
    d.name, 
    COUNT(p.id) as positions,
    MIN(p.fixtime) as earliest,
    MAX(p.fixtime) as latest
FROM tc_devices d 
LEFT JOIN tc_positions p ON d.id = p.deviceid 
GROUP BY d.id, d.name 
ORDER BY d.id;
"

# Cleanup
rm -f /tmp/positions_10k.sql
docker exec $DB_CONTAINER rm -f /tmp/positions_10k.sql /tmp/batch.sql 2>/dev/null

echo ""
echo "=== Import Complete ==="
echo "Imported $FINAL_COUNT positions from traccar_dump"
