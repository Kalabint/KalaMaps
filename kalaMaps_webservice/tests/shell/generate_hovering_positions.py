#!/usr/bin/env python3
"""
Generate tc_positions test data as tab-separated rows on stdout.

  generate_hovering_positions.py            20k positions hovering around a point
  generate_hovering_positions.py route      80,002 positions of a moving route

Hovering (hovering_20k.sql.gz):
- Most positions hover within 50m of center
- Occasional outliers go up to 200m away
- Outliers have varying speeds (1-5 km/h slow, ~50 km/h fast)

Route (utrecht_trace_80k.sql.gz):
- A loop between public railway stations, starting in Utrecht, one fix per second
- Each leg accelerates, cruises and brakes on the straight line to the next
  station; each station is a dwell with a few metres of scatter
- Seeded, so the output is the same on every run:
    python3 generate_hovering_positions.py route | gzip -n > utrecht_trace_80k.sql.gz
"""

import random
import math
import struct
import sys
from datetime import datetime, timedelta

# Central point (Utrecht city center)
CENTER_LAT = 52.0907
CENTER_LON = 5.1214

# Constants
EARTH_RADIUS_M = 6371000  # Earth radius in meters
TOTAL_POSITIONS = 20000
OUTLIER_PROBABILITY = 0.05  # 5% of positions are outliers
FAST_OUTLIER_PROBABILITY = 0.3  # 30% of outliers are fast

def _wkb_encode_point(lon, lat):
    """Encode longitude and latitude as WKB point geometry for PostGIS"""
    # WKB format for point (little endian, SRID 4326)
    # Structure: byteOrder(1) + geometryType(4) + SRID(4) + X(8) + Y(8)
    byte_order = 1  # Little endian
    geometry_type = 0x20000001  # Point with SRID
    srid = 4326  # WGS84
    
    # Pack the components
    wkb = struct.pack('<BII', byte_order, geometry_type, srid)
    wkb += struct.pack('<dd', lon, lat)
    
    # Convert to hex string (without the '0101000020E6100000' prefix which is already in the template)
    return wkb[9:].hex().upper()  # Skip the 9 header bytes (1 + 4 + 4) since they're in the template

def offset_coordinates(lat, lon, distance_m, bearing_deg):
    """Offset lat/lon by distance in meters at given bearing"""
    bearing_rad = math.radians(bearing_deg)
    lat_rad = math.radians(lat)
    lon_rad = math.radians(lon)
    
    angular_distance = distance_m / EARTH_RADIUS_M
    
    new_lat_rad = math.asin(
        math.sin(lat_rad) * math.cos(angular_distance) +
        math.cos(lat_rad) * math.sin(angular_distance) * math.cos(bearing_rad)
    )
    
    new_lon_rad = lon_rad + math.atan2(
        math.sin(bearing_rad) * math.sin(angular_distance) * math.cos(lat_rad),
        math.cos(angular_distance) - math.sin(lat_rad) * math.sin(new_lat_rad)
    )
    
    return math.degrees(new_lat_rad), math.degrees(new_lon_rad)

def generate_position(prev_lat, prev_lon, is_outlier, is_fast):
    """Generate a single position"""
    if is_outlier:
        # Outlier: 100-200m from center
        distance = random.uniform(100, 200)
        bearing = random.uniform(0, 360)
        lat, lon = offset_coordinates(CENTER_LAT, CENTER_LON, distance, bearing)
        
        if is_fast:
            # Fast outlier: 40-60 km/h
            speed = random.uniform(11.1, 16.7)  # m/s
        else:
            # Slow outlier: 1-5 km/h
            speed = random.uniform(0.28, 1.39)  # m/s
    else:
        # Normal hovering: 0-50m from previous position
        distance = random.uniform(0, 50)
        bearing = random.uniform(0, 360)
        lat, lon = offset_coordinates(prev_lat, prev_lon, distance, bearing)
        
        # Hovering speed: 0-3 km/h
        speed = random.uniform(0, 0.83)  # m/s
    
    # Calculate bearing from previous position
    if prev_lat and prev_lon:
        dlat = lat - prev_lat
        dlon = lon - prev_lon
        course = (math.degrees(math.atan2(dlon, dlat)) + 360) % 360
    else:
        course = random.uniform(0, 360)
    
    return lat, lon, speed, course

def hovering():
    """20k positions hovering around CENTER_LAT/CENTER_LON."""
    start_time = datetime(2025, 8, 4, 15, 0, 0)  # Start after the preceding test device ends
    positions = []

    prev_lat, prev_lon = CENTER_LAT, CENTER_LON

    for i in range(TOTAL_POSITIONS):
        # Determine if this is an outlier
        is_outlier = random.random() < OUTLIER_PROBABILITY
        is_fast = is_outlier and (random.random() < FAST_OUTLIER_PROBABILITY)

        lat, lon, speed, course = generate_position(prev_lat, prev_lon, is_outlier, is_fast)

        # Time: 1 second per position
        timestamp = start_time + timedelta(seconds=i)

        # Altitude: slight variation around 10m
        altitude = random.uniform(8, 12)

        # Accuracy: better when hovering, worse for outliers
        accuracy = random.uniform(5, 10) if not is_outlier else random.uniform(10, 20)

        # Generate attributes JSON
        motion = speed > 0.5
        attributes = f'{{"motion":{str(motion).lower()},"odometer":{i},"activity":"still","batteryLevel":50,"charge":false,"distance":0.0,"totalDistance":{i * 10}}}'

        # Format as tab-separated values matching tc_positions structure
        row = [
            str(200000 + i),  # id
            'osmand',  # protocol
            '6',  # deviceid (will be replaced with actual device ID)
            timestamp.strftime('%Y-%m-%d %H:%M:%S.%f')[:-3],  # servertime
            timestamp.strftime('%Y-%m-%d %H:%M:%S.%f')[:-3],  # devicetime
            timestamp.strftime('%Y-%m-%d %H:%M:%S.%f')[:-3],  # fixtime
            't',  # valid
            f'{lat:.7f}',  # latitude
            f'{lon:.7f}',  # longitude
            f'{altitude:.2f}',  # altitude
            f'{speed:.7f}',  # speed (m/s)
            f'{course:.0f}',  # course
            '\\N',  # address (NULL)
            attributes,  # attributes
            f'{accuracy:.2f}',  # accuracy
            'null',  # network
            'null',  # geofenceids
            f'0101000020E6100000{_wkb_encode_point(lon, lat)}'  # Proper WKB point geometry
        ]

        positions.append('\t'.join(row))

        # Update previous position for next iteration
        prev_lat, prev_lon = lat, lon

    for pos in positions:
        print(pos)


# Route: a seeded loop between public railway stations, one fix per second.
ROUTE_SEED = 20250101
ROUTE_POSITIONS = 80002
ROUTE_START = datetime(2025, 1, 1, 8, 0, 0)
ROUTE_WAYPOINTS = [
    (52.0894, 5.1101),  # Utrecht Centraal
    (52.3791, 4.9003),  # Amsterdam Centraal
    (52.3874, 4.6383),  # Haarlem
    (52.1663, 4.4817),  # Leiden Centraal
    (52.0809, 4.3247),  # Den Haag Centraal
    (51.9244, 4.4690),  # Rotterdam Centraal
]
ACCEL_MPS2 = 1.0
BRAKE_MPS2 = 1.2
MPS_TO_KNOTS = 1.943844

def distance_m(lat1, lon1, lat2, lon2):
    """Great-circle distance in meters"""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))

def bearing_deg(lat1, lon1, lat2, lon2):
    """Initial bearing from point 1 to point 2, degrees clockwise from north"""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360

def route():
    """ROUTE_POSITIONS positions of a drive around ROUTE_WAYPOINTS, with a dwell at each."""
    rng = random.Random(ROUTE_SEED)
    lat, lon = ROUTE_WAYPOINTS[0]
    target = 1
    speed = 0.0  # m/s
    dwell_left = rng.randint(600, 1500)
    cruise = rng.uniform(22.0, 27.0)
    travelled = 0.0
    battery = 80.0

    for i in range(ROUTE_POSITIONS):
        driving = dwell_left <= 0
        if driving:
            t_lat, t_lon = ROUTE_WAYPOINTS[target]
            remaining = distance_m(lat, lon, t_lat, t_lon)
            wanted = cruise + math.sin(i / 37.0)
            speed = min(speed + ACCEL_MPS2, wanted, math.sqrt(2 * BRAKE_MPS2 * remaining))
            course = bearing_deg(lat, lon, t_lat, t_lon)
            step = min(speed, remaining)
            lat, lon = offset_coordinates(lat, lon, step, course)
            fix_lat, fix_lon = offset_coordinates(lat, lon, abs(rng.gauss(0, 2.0)), rng.uniform(0, 360))
            course = (course + rng.gauss(0, 1.0)) % 360
            battery = min(100.0, battery + 1 / 120)
            if remaining - step < 15:
                lat, lon = t_lat, t_lon
                speed = 0.0
                target = (target + 1) % len(ROUTE_WAYPOINTS)
                dwell_left = rng.randint(600, 1500)
                cruise = rng.uniform(22.0, 27.0)
        else:
            step = 0.0
            speed = rng.uniform(0, 0.3)
            course = rng.uniform(0, 360)
            fix_lat, fix_lon = offset_coordinates(lat, lon, abs(rng.gauss(0, 4.0)), rng.uniform(0, 360))
            battery = max(5.0, battery - 1 / 1200)
            dwell_left -= 1
        travelled += step

        fix_lat, fix_lon = round(fix_lat, 7), round(fix_lon, 7)
        timestamp = (ROUTE_START + timedelta(seconds=i)).strftime('%Y-%m-%d %H:%M:%S.%f')[:-3]
        activity = 'in_vehicle' if driving else 'still'
        attributes = (
            f'{{"motion":{str(driving).lower()},"odometer":{int(travelled)},"activity":"{activity}",'
            f'"batteryLevel":{int(battery)},"charge":{str(driving).lower()},'
            f'"distance":{step:.3f},"totalDistance":{travelled:.3f}}}'
        )
        row = [
            str(i + 1),  # id
            'osmand',  # protocol
            '1',  # deviceid (will be replaced with actual device ID)
            timestamp,  # servertime
            timestamp,  # devicetime
            timestamp,  # fixtime
            't',  # valid
            f'{fix_lat:.7f}',  # latitude
            f'{fix_lon:.7f}',  # longitude
            f'{rng.uniform(1, 9):.2f}',  # altitude
            f'{speed * MPS_TO_KNOTS:.7f}',  # speed (knots)
            f'{course:.0f}',  # course
            '\\N',  # address (NULL)
            attributes,  # attributes
            f'{rng.uniform(3, 8):.2f}',  # accuracy
            'null',  # network
            'null',  # geofenceids
            f'0101000020E6100000{_wkb_encode_point(fix_lon, fix_lat)}'  # WKB point geometry
        ]
        print('\t'.join(row))

if __name__ == '__main__':
    if sys.argv[1:] == ['route']:
        route()
    else:
        hovering()
