-- GPS Data Thinning Functions for KalaMaps
-- This script creates the spatial data pruner functions used by cron jobs

-- Main pruner function that processes GPS data
CREATE OR REPLACE PROCEDURE spatial_data_pruner_kalamaps(
    target_table TEXT,
    distance_threshold_meters DOUBLE PRECISION,
    time_cutoff_minutes INTEGER
)
LANGUAGE plpgsql
AS $$
DECLARE
    cur_device RECORD;
    cur_record RECORD;
    ref_record RECORD;
    future_record RECORD;
    random_skipped_record RECORD;
    skipped_count INT;
    skipped_jitter_count INT;
    prune_start_id INT;
    time_check_interval INTERVAL := INTERVAL '30 seconds';
    apply_30_sec_check BOOLEAN := distance_threshold_meters < 150;
    target_table_has_records BOOLEAN;

BEGIN
    -- Loop through each deviceid
    EXECUTE format('SELECT COUNT(*) > 0 FROM %I', target_table) INTO target_table_has_records;
    IF target_table_has_records THEN
        RAISE NOTICE 'Table already has records, resuming...';
    ELSE
        RAISE NOTICE 'New table, beginning processing...';
    END IF;

    FOR cur_device IN SELECT DISTINCT deviceid FROM tc_positions ORDER BY deviceid
    LOOP
        RAISE NOTICE 'Now working on DeviceID: %', cur_device;
        -- Set prune_start_id based on target_table_has_records
        IF target_table_has_records THEN
            EXECUTE format('SELECT COALESCE(MAX(id), 0) FROM %I WHERE deviceid = $1', target_table)
            INTO prune_start_id
            USING cur_device.deviceid;
            
        ELSE
            prune_start_id := 0;
        END IF;
        
        ref_record := NULL;
        skipped_count := 0;
        skipped_jitter_count := 0;

        -- Iterate over records for the current deviceid, starting from prune_start_id
        FOR cur_record IN SELECT * FROM tc_positions WHERE deviceid = cur_device.deviceid AND id > prune_start_id ORDER BY fixtime
        LOOP
            -- Initialize reference record if not set
            IF ref_record IS NULL THEN
                ref_record := cur_record;
                skipped_count := 0;
                skipped_jitter_count := 0;
            END IF;

            -- Check distance and time criteria
            IF ST_DistanceSphere(cur_record.geom, ref_record.geom) > distance_threshold_meters OR cur_record.fixtime > ref_record.fixtime + INTERVAL '1 minute' * time_cutoff_minutes THEN
                -- Insert random skipped record if more than one was skipped
                IF apply_30_sec_check AND skipped_count > 1 THEN
                    -- Look ahead 30 seconds to check if criteria still hold
                        SELECT * INTO future_record
                        FROM tc_positions
                        WHERE deviceid = cur_device.deviceid
                        AND fixtime >= cur_record.fixtime + time_check_interval
                        ORDER BY fixtime
                        LIMIT 1;
            
                        -- Check if future record still meets criteria
                        IF ST_DistanceSphere(future_record.geom, ref_record.geom) < distance_threshold_meters THEN
                            -- Count skipped records
                            SELECT COUNT(*) INTO skipped_jitter_count
                            FROM tc_positions
                            WHERE deviceid = cur_device.deviceid
                            AND fixtime > ref_record.fixtime
                            AND fixtime < future_record.fixtime;
                        END IF;
                END IF;

                        IF skipped_jitter_count = 0 THEN
                        -- Fetch one random record from the skipped set
                        SELECT * INTO random_skipped_record
                        FROM tc_positions
                        WHERE deviceid = cur_device.deviceid
                            AND fixtime > ref_record.fixtime
                            AND fixtime < cur_record.fixtime
                        ORDER BY RANDOM()
                        LIMIT 1;

                        -- Insert the randomly selected skipped record
                        EXECUTE format('INSERT INTO %I (id, deviceid, fixtime, altitude, speed, course, accuracy, attributes, geom, skipped_points) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', target_table)
                        USING random_skipped_record.id, random_skipped_record.deviceid, random_skipped_record.fixtime, random_skipped_record.altitude, random_skipped_record.speed, random_skipped_record.course, random_skipped_record.accuracy, random_skipped_record.attributes, random_skipped_record.geom, skipped_count - 1;
                    END IF;

                -- Update reference record and reset skipped count
                IF skipped_jitter_count > 0 THEN
                    skipped_jitter_count := skipped_jitter_count - 1;
                END IF;
                ref_record := cur_record;
                skipped_count := 0;
            ELSE
                -- Increment skipped count
                skipped_count := skipped_count + 1;
            END IF;
        END LOOP;
    END LOOP;
END;
$$;

-- Setup function that creates table if needed and calls pruner
CREATE OR REPLACE PROCEDURE spatial_data_pruner_setup(
    target_table TEXT,
    distance_threshold_meters DOUBLE PRECISION,
    time_cutoff_minutes INTEGER
)
LANGUAGE plpgsql
AS $$
BEGIN
    -- Check if the table already exists
    IF NOT EXISTS (SELECT FROM pg_tables WHERE tablename = target_table) THEN
        -- Create the table with dynamic table name
        RAISE NOTICE 'New table, creating...';
        EXECUTE format('
            CREATE TABLE %I (
                id BIGINT,
                deviceid INTEGER,
                fixtime TIMESTAMP WITHOUT TIME ZONE,
                altitude DOUBLE PRECISION,
                speed DOUBLE PRECISION,
                course DOUBLE PRECISION,
                accuracy DOUBLE PRECISION,
                attributes CHARACTER VARYING,
                geom geometry(Point, 4326),
                skipped_points INTEGER
            )', target_table);

        -- Create indexes
        EXECUTE format('CREATE INDEX %I ON %I USING GIST (geom)', 'idx_' || target_table || '_geom', target_table);
        EXECUTE format('CREATE INDEX %I ON %I USING btree (fixtime)', 'idx_' || target_table || '_fixtime', target_table);
        EXECUTE format('CREATE INDEX %I ON %I USING btree (deviceid, fixtime)', 'idx_' || target_table || '_deviceid_fixtime', target_table);
    END IF;

    -- Call the thin_positions function with dynamic parameters
    RAISE NOTICE 'Calling spatial_data_pruner_kalamaps...';
    CALL spatial_data_pruner_kalamaps(target_table, distance_threshold_meters, time_cutoff_minutes);
END;
$$;
