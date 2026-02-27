-- H3 Index Population Functions
-- This script creates functions and triggers to automatically populate H3 indexes for tc_positions
-- 
-- AUTOMATIC INDEX CREATION:
-- - A trigger automatically creates H3 indexes when new positions are inserted into tc_positions
-- - H3 indexes are generated at resolutions: 13, 11, 10, 9, 8, and 6
-- - The trigger runs AFTER INSERT, so it doesn't block the position insert operation
-- 
-- BACKFILL FUNCTIONS:
-- - kalamaps_populate_all_h3_indexes() - Process all unindexed positions (for historical data)
-- - kalamaps_populate_h3_indexes_batch() - Process positions in batches of 100
-- - These are only needed for backfilling data that existed before the trigger was created

-- Create H3 hash storage table if not exists
CREATE TABLE IF NOT EXISTS kalamaps_h3_hashes (
    id SERIAL PRIMARY KEY,
    h3_hash TEXT UNIQUE NOT NULL,
    h3_resolution INTEGER NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_h3_hashes_hash ON kalamaps_h3_hashes(h3_hash);
CREATE INDEX IF NOT EXISTS idx_h3_hashes_resolution ON kalamaps_h3_hashes(h3_resolution);

-- Create link table between tc_positions and H3 hashes
CREATE TABLE IF NOT EXISTS "kalaMaps_h3_indexes" (
    id SERIAL PRIMARY KEY,
    tc_position_id INTEGER NOT NULL REFERENCES tc_positions(id) ON DELETE CASCADE,
    h3_13_id INTEGER REFERENCES kalamaps_h3_hashes(id),
    h3_11_id INTEGER REFERENCES kalamaps_h3_hashes(id),
    h3_10_id INTEGER REFERENCES kalamaps_h3_hashes(id),
    h3_9_id INTEGER REFERENCES kalamaps_h3_hashes(id),
    h3_8_id INTEGER REFERENCES kalamaps_h3_hashes(id),
    h3_6_id INTEGER REFERENCES kalamaps_h3_hashes(id),
    created_at TIMESTAMP DEFAULT NOW(),
    UNIQUE(tc_position_id)
);

CREATE INDEX IF NOT EXISTS idx_h3_link_tc_position ON "kalaMaps_h3_indexes"(tc_position_id);
CREATE INDEX IF NOT EXISTS idx_h3_link_h3_13 ON "kalaMaps_h3_indexes"(h3_13_id);
CREATE INDEX IF NOT EXISTS idx_h3_link_h3_11 ON "kalaMaps_h3_indexes"(h3_11_id);
CREATE INDEX IF NOT EXISTS idx_h3_link_h3_10 ON "kalaMaps_h3_indexes"(h3_10_id);
CREATE INDEX IF NOT EXISTS idx_h3_link_h3_9 ON "kalaMaps_h3_indexes"(h3_9_id);
CREATE INDEX IF NOT EXISTS idx_h3_link_h3_8 ON "kalaMaps_h3_indexes"(h3_8_id);
CREATE INDEX IF NOT EXISTS idx_h3_link_h3_6 ON "kalaMaps_h3_indexes"(h3_6_id);

-- Helper function to insert H3 hash and return its ID
CREATE OR REPLACE FUNCTION _kalamaps_insert_h3_hash_and_get_id(h3_hash_val h3index, resolution INT)
RETURNS INTEGER AS $$
DECLARE
    hash_id INTEGER;
    hash_text TEXT;
BEGIN
    -- Convert h3index to text for storage
    hash_text := h3_hash_val::TEXT;
    
    -- Try to get existing hash ID
    SELECT id INTO hash_id FROM kalamaps_h3_hashes WHERE h3_hash = hash_text;
    
    -- If not found, insert it
    IF hash_id IS NULL THEN
        INSERT INTO kalamaps_h3_hashes (h3_hash, h3_resolution)
        VALUES (hash_text, resolution)
        ON CONFLICT (h3_hash) DO NOTHING
        RETURNING id INTO hash_id;
        
        -- If concurrent insert happened, fetch the ID
        IF hash_id IS NULL THEN
            SELECT id INTO hash_id FROM kalamaps_h3_hashes WHERE h3_hash = hash_text;
        END IF;
    END IF;
    
    RETURN hash_id;
END;
$$ LANGUAGE plpgsql;

-- Main function to populate H3 indexes in batches
CREATE OR REPLACE FUNCTION kalamaps_populate_h3_indexes_batch()
RETURNS VOID AS $$
DECLARE
    rec RECORD;
    h3_13_id INTEGER;
    h3_11_id INTEGER;
    h3_10_id INTEGER;
    h3_9_id INTEGER;
    h3_8_id INTEGER;
    h3_6_id INTEGER;
    counter INT := 0;
    batch_size INT := 100;  -- Define batch size
    last_processed_id INT;
BEGIN
    -- Get the highest processed tc_position_id from kalamaps_tc_position_h3_link
    SELECT COALESCE(MAX(tc_position_id), 0) INTO last_processed_id FROM kalamaps_tc_position_h3_link;
    
    FOR rec IN 
        SELECT tp.id, tp.latitude, tp.longitude 
        FROM tc_positions tp
        WHERE tp.id > last_processed_id
        ORDER BY tp.id  -- Ensure consistent ordering
    LOOP
        BEGIN
            -- Convert latitude and longitude to H3 index for various resolutions and get their IDs
            h3_13_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 13), 13);
            h3_11_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 11), 11);
            h3_10_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 10), 10);
            h3_9_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 9), 9);
            h3_8_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 8), 8);
            h3_6_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 6), 6);

            -- Insert the new H3 index IDs into the table
            INSERT INTO kalamaps_tc_position_h3_link (tc_position_id, h3_13_id, h3_11_id, h3_10_id, h3_9_id, h3_8_id, h3_6_id)
            VALUES (rec.id, h3_13_id, h3_11_id, h3_10_id, h3_9_id, h3_8_id, h3_6_id);

            -- Increment the counter
            counter := counter + 1;

            -- Log progress every batch_size records
            IF counter % batch_size = 0 THEN
                RAISE NOTICE 'Processed % records', counter;
                RETURN;  -- Exit the loop after processing the batch
            END IF;

        EXCEPTION
            WHEN OTHERS THEN
                -- Handle exceptions (e.g., logging the error)
                RAISE NOTICE 'Error processing tc_position_id %: %', rec.id, SQLERRM;
                -- Continue processing next record
        END;
    END LOOP;

    -- Final log for total processed records
    RAISE NOTICE 'Total records processed: %', counter;
END;
$$ LANGUAGE plpgsql;

-- Function to get processing status
CREATE OR REPLACE FUNCTION kalamaps_h3_index_status()
RETURNS TABLE (
    total_positions BIGINT,
    indexed_positions BIGINT,
    remaining_positions BIGINT,
    progress_percent NUMERIC
) AS $$
BEGIN
    RETURN QUERY
    SELECT 
        COUNT(*)::BIGINT as total_positions,
        (SELECT COUNT(*)::BIGINT FROM "kalaMaps_h3_indexes") as indexed_positions,
        (COUNT(*) - (SELECT COUNT(*) FROM "kalaMaps_h3_indexes"))::BIGINT as remaining_positions,
        ROUND((SELECT COUNT(*)::NUMERIC FROM "kalaMaps_h3_indexes") / COUNT(*)::NUMERIC * 100, 2) as progress_percent
    FROM tc_positions;
END;
$$ LANGUAGE plpgsql;

-- Main function to populate all H3 indexes (non-batched, processes all records)
CREATE OR REPLACE FUNCTION kalamaps_populate_all_h3_indexes()
RETURNS VOID AS $$
DECLARE
    rec RECORD;
    h3_13_id INTEGER;
    h3_11_id INTEGER;
    h3_10_id INTEGER;
    h3_9_id INTEGER;
    h3_8_id INTEGER;
    h3_6_id INTEGER;
    counter INT := 0;
    batch_size INT := 1000;
    last_processed_id INT;
BEGIN
    SELECT COALESCE(MAX(tc_position_id), 0) INTO last_processed_id FROM "kalaMaps_h3_indexes";
    
    FOR rec IN 
        SELECT tp.id, tp.latitude, tp.longitude 
        FROM tc_positions tp
        WHERE tp.id > last_processed_id
        ORDER BY tp.id
    LOOP
        BEGIN
            h3_13_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 13), 13);
            h3_11_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 11), 11);
            h3_10_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 10), 10);
            h3_9_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 9), 9);
            h3_8_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 8), 8);
            h3_6_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(rec.longitude, rec.latitude), 6), 6);

            INSERT INTO "kalaMaps_h3_indexes" (tc_position_id, h3_13_id, h3_11_id, h3_10_id, h3_9_id, h3_8_id, h3_6_id)
            VALUES (rec.id, h3_13_id, h3_11_id, h3_10_id, h3_9_id, h3_8_id, h3_6_id);

            counter := counter + 1;

            IF counter % batch_size = 0 THEN
                RAISE NOTICE 'Processed % records', counter;
            END IF;

        EXCEPTION
            WHEN OTHERS THEN
                RAISE NOTICE 'Error processing tc_position_id %: %', rec.id, SQLERRM;
        END;
    END LOOP;

    RAISE NOTICE 'Total records processed: %', counter;
END;
$$ LANGUAGE plpgsql;

-- Wrapper function for cron job (named generate_h3_indexes for compatibility)
CREATE OR REPLACE FUNCTION generate_h3_indexes()
RETURNS VOID AS $$
BEGIN
    PERFORM kalamaps_populate_all_h3_indexes();
END;
$$ LANGUAGE plpgsql;

-- Trigger function to automatically create H3 indexes on INSERT
CREATE OR REPLACE FUNCTION kalamaps_auto_create_h3_indexes()
RETURNS TRIGGER AS $$
DECLARE
    h3_13_id INTEGER;
    h3_11_id INTEGER;
    h3_10_id INTEGER;
    h3_9_id INTEGER;
    h3_8_id INTEGER;
    h3_6_id INTEGER;
BEGIN
    -- Generate H3 indexes for all resolutions
    h3_13_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 13), 13);
    h3_11_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 11), 11);
    h3_10_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 10), 10);
    h3_9_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 9), 9);
    h3_8_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 8), 8);
    h3_6_id := _kalamaps_insert_h3_hash_and_get_id(h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 6), 6);
    
    -- Insert H3 indexes into the link table
    INSERT INTO "kalaMaps_h3_indexes" (tc_position_id, h3_13_id, h3_11_id, h3_10_id, h3_9_id, h3_8_id, h3_6_id)
    VALUES (NEW.id, h3_13_id, h3_11_id, h3_10_id, h3_9_id, h3_8_id, h3_6_id)
    ON CONFLICT (tc_position_id) DO NOTHING;
    
    RETURN NEW;
EXCEPTION
    WHEN OTHERS THEN
        RAISE WARNING 'Failed to create H3 indexes for tc_position_id %: %', NEW.id, SQLERRM;
        RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Create trigger on tc_positions table
DROP TRIGGER IF EXISTS trigger_auto_create_h3_indexes ON tc_positions;
CREATE TRIGGER trigger_auto_create_h3_indexes
    AFTER INSERT ON tc_positions
    FOR EACH ROW
    EXECUTE FUNCTION kalamaps_auto_create_h3_indexes();

-- Grant permissions
GRANT EXECUTE ON FUNCTION _kalamaps_insert_h3_hash_and_get_id(h3index, INT) TO kalamaps_user;
GRANT EXECUTE ON FUNCTION kalamaps_populate_h3_indexes_batch() TO kalamaps_user;
GRANT EXECUTE ON FUNCTION kalamaps_populate_all_h3_indexes() TO kalamaps_user;
GRANT EXECUTE ON FUNCTION generate_h3_indexes() TO kalamaps_user;
GRANT EXECUTE ON FUNCTION kalamaps_h3_index_status() TO kalamaps_user;
GRANT ALL ON TABLE kalamaps_h3_hashes TO kalamaps_user;
GRANT ALL ON TABLE "kalaMaps_h3_indexes" TO kalamaps_user;
GRANT USAGE, SELECT ON SEQUENCE kalamaps_h3_hashes_id_seq TO kalamaps_user;
GRANT USAGE, SELECT ON SEQUENCE "kalaMaps_h3_indexes_id_seq" TO kalamaps_user;
