import h3
from datetime import datetime

MIN_SPEED_KMH = 2.0
H3_RESOLUTION = 12

def get_time_phase(dt: datetime) -> str:
    is_weekend = dt.weekday() >= 5
    day_type = 'Weekend' if is_weekend else 'Weekday'
    
    hour = dt.hour
    if 6 <= hour < 10:
        phase = 'MorningPeak'
    elif 10 <= hour < 15:
        phase = 'MiddayBase'
    elif 15 <= hour < 19:
        phase = 'EveningPeak'
    else:
        phase = 'Night'
        
    return f"{day_type}_{phase}"

def get_hour_dow(dt: datetime) -> str:
    # Format: dayOfWeek_hour (0_08 for Monday 8AM)
    return f"{dt.weekday()}_{dt.hour:02d}"

def process_point(device_id, lat, lon, speed, course, timestamp, last_cell):
    """
    Returns edge_index if valid neighbor transition, else None
    """
    if speed < MIN_SPEED_KMH:
        return None, None
        
    current_cell = h3.geo_to_h3(lat, lon, H3_RESOLUTION)
    
    if not last_cell or last_cell == current_cell:
        return None, current_cell
        
    if h3.h3_indexes_are_neighbors(last_cell, current_cell):
        edge_index = h3.get_h3_unidirectional_edge(last_cell, current_cell)
        return edge_index, current_cell
    else:
        return None, current_cell
