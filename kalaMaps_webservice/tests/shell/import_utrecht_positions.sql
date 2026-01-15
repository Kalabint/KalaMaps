-- Import Utrecht trace positions (80k total)
-- Distribute: 20k each to devices 1-4, device 5 remains empty

-- Device 1: rows 1-20000
INSERT INTO tc_positions (protocol, deviceid, servertime, devicetime, fixtime, valid, latitude, longitude, altitude, speed, course, address, attributes, accuracy, network, geofenceids, geom)
SELECT 
    protocol,
    :dev1 as deviceid,
    servertime,
    devicetime,
    fixtime,
    valid,
    latitude,
    longitude,
    altitude,
    speed,
    course,
    address,
    attributes,
    accuracy,
    network,
    geofenceids,
    geom
FROM utrecht_positions
WHERE row_num BETWEEN 1 AND 20000;

-- Device 2: rows 20001-40000
INSERT INTO tc_positions (protocol, deviceid, servertime, devicetime, fixtime, valid, latitude, longitude, altitude, speed, course, address, attributes, accuracy, network, geofenceids, geom)
SELECT 
    protocol,
    :dev2 as deviceid,
    servertime,
    devicetime,
    fixtime,
    valid,
    latitude,
    longitude,
    altitude,
    speed,
    course,
    address,
    attributes,
    accuracy,
    network,
    geofenceids,
    geom
FROM utrecht_positions
WHERE row_num BETWEEN 20001 AND 40000;

-- Device 3: rows 40001-60000
INSERT INTO tc_positions (protocol, deviceid, servertime, devicetime, fixtime, valid, latitude, longitude, altitude, speed, course, address, attributes, accuracy, network, geofenceids, geom)
SELECT 
    protocol,
    :dev3 as deviceid,
    servertime,
    devicetime,
    fixtime,
    valid,
    latitude,
    longitude,
    altitude,
    speed,
    course,
    address,
    attributes,
    accuracy,
    network,
    geofenceids,
    geom
FROM utrecht_positions
WHERE row_num BETWEEN 40001 AND 60000;

-- Device 4: rows 60001-80000
INSERT INTO tc_positions (protocol, deviceid, servertime, devicetime, fixtime, valid, latitude, longitude, altitude, speed, course, address, attributes, accuracy, network, geofenceids, geom)
SELECT 
    protocol,
    :dev4 as deviceid,
    servertime,
    devicetime,
    fixtime,
    valid,
    latitude,
    longitude,
    altitude,
    speed,
    course,
    address,
    attributes,
    accuracy,
    network,
    geofenceids,
    geom
FROM utrecht_positions
WHERE row_num BETWEEN 60001 AND 80000;

-- Device 5: No positions (remains empty)

-- Update tc_devices to point to the last position and fill out other fields
UPDATE tc_devices d
SET 
    positionid = last_pos.id,
    lastupdate = last_pos.fixtime,
    status = 'online'
FROM (
    SELECT DISTINCT ON (p.deviceid)
        p.id,
        p.deviceid,
        p.fixtime
    FROM tc_positions p
    WHERE p.deviceid IN (:dev1, :dev2, :dev3, :dev4)
    ORDER BY p.deviceid, p.fixtime DESC
) last_pos
WHERE d.id = last_pos.deviceid
  AND d.id IN (:dev1, :dev2, :dev3, :dev4);

-- Show summary
SELECT 
    d.id as device_id,
    d.name as device_name,
    d.status,
    d.lastupdate,
    d.positionid as last_position_id,
    COUNT(p.id) as position_count,
    MIN(p.fixtime) as earliest,
    MAX(p.fixtime) as latest
FROM tc_devices d
LEFT JOIN tc_positions p ON d.id = p.deviceid
WHERE d.id IN (:dev1, :dev2, :dev3, :dev4, :dev5)
GROUP BY d.id, d.name, d.status, d.lastupdate, d.positionid
ORDER BY d.id;
