#!/usr/bin/env python3
"""
Generate 20k GPS positions with hovering behavior around a central point.
- Most positions hover within 50m of center
- Occasional outliers go up to 200m away
- Outliers have varying speeds (1-5 km/h slow, ~50 km/h fast)
"""

import random
import math
import struct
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
    return wkb[12:].hex().upper()  # Skip the first 12 bytes (header) since they're in the template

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

# Generate positions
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

# Output
for pos in positions:
    print(pos)
