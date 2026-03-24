-- H3 Index Trigger for Automatic Creation on Insert
-- This trigger automatically creates H3 indexes when positions are inserted into tc_positions
-- Works with the existing kalaMaps_h3_indexes table structure (VARCHAR columns)

-- Trigger function to automatically create H3 indexes on INSERT
CREATE OR REPLACE FUNCTION kalamaps_auto_create_h3_indexes()
RETURNS TRIGGER AS $$
BEGIN
    -- Insert H3 indexes into the table using the existing VARCHAR structure
    INSERT INTO "kalaMaps_h3_indexes" (
        tc_position_id, 
        h3_13, 
        h3_11, 
        h3_10, 
        h3_9, 
        h3_8, 
        h3_6
    )
    VALUES (
        NEW.id,
        h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 13)::TEXT,
        h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 11)::TEXT,
        h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 10)::TEXT,
        h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 9)::TEXT,
        h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 8)::TEXT,
        h3_lat_lng_to_cell(point(NEW.longitude, NEW.latitude), 6)::TEXT
    )
    ON CONFLICT (tc_position_id) DO NOTHING;
    
    RETURN NEW;
EXCEPTION
    WHEN OTHERS THEN
        -- Log warning but don't fail the insert
        RAISE WARNING 'Failed to create H3 indexes for tc_position_id %: %', NEW.id, SQLERRM;
        RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Drop existing trigger if it exists
DROP TRIGGER IF EXISTS trigger_auto_create_h3_indexes ON tc_positions;

-- Create trigger on tc_positions table
CREATE TRIGGER trigger_auto_create_h3_indexes
    AFTER INSERT ON tc_positions
    FOR EACH ROW
    EXECUTE FUNCTION kalamaps_auto_create_h3_indexes();

-- Grant permissions
GRANT EXECUTE ON FUNCTION kalamaps_auto_create_h3_indexes() TO kalamaps_user;

-- Verify trigger was created
SELECT 
    trigger_name, 
    event_manipulation, 
    event_object_table,
    action_timing
FROM information_schema.triggers
WHERE trigger_name = 'trigger_auto_create_h3_indexes';
