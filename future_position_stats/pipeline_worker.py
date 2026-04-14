import psycopg2
import math
import pickle
from tdigest import TDigest
from pipeline import process_point, get_time_phase, get_hour_dow
from datetime import datetime

EWMA_ALPHA = 0.2

def calculate_new_stats(n, sum_speed, m2, sum_cos, sum_sin, speed, course, td):
    n += 1
    
    if n == 1:
        m2 = 0.0
    else:
        mean_old = (sum_speed - speed) / (n - 1) if (n - 1) > 0 else 0
        mean_new = (sum_speed + speed) / n
        m2 += (speed - mean_old) * (speed - mean_new)
        
    sum_speed += speed
        
    if course is not None:
        course_rad = math.radians(course)
        sum_cos += math.cos(course_rad)
        sum_sin += math.sin(course_rad)
        
    td.update(speed)
    
    return n, sum_speed, m2, sum_cos, sum_sin, pickle.dumps(td)

def process_and_store(conn, point_data):
    """
    Processes a single telemetry point and updates EWMA, 8-bin, and 168-bin profiles.
    """
    device_id = point_data['device_id']
    lat = point_data['lat']
    lon = point_data['lon']
    speed = point_data['speed']
    course = point_data['course']
    timestamp = point_data['timestamp']
    
    cur = conn.cursor()
    
    try:
        # 1. Fetch last state
        cur.execute("SELECT last_h3_cell FROM public.device_last_cell WHERE device_id = %s", (device_id,))
        row = cur.fetchone()
        last_cell = row[0] if row else None
        
        # 2. Process point
        edge_index, current_cell = process_point(device_id, lat, lon, speed, course, timestamp, last_cell)
        
        # 3. Update device state
        cur.execute("""
            INSERT INTO public.device_last_cell (device_id, last_h3_cell, last_timestamp)
            VALUES (%s, %s, %s)
            ON CONFLICT (device_id) DO UPDATE SET last_h3_cell = EXCLUDED.last_h3_cell, last_timestamp = EXCLUDED.last_timestamp
        """, (device_id, current_cell, timestamp))
        
        if not edge_index:
            conn.commit()
            return "No edge generated"
            
        time_phase = get_time_phase(timestamp)
        hour_dow = get_hour_dow(timestamp)
        
        # 4. Upsert Tier 3: Real-Time EWMA
        cur.execute("""
            SELECT ewma_speed FROM public.traffic_live_ewma WHERE h3_edge_index = %s
        """, (edge_index,))
        ewma_row = cur.fetchone()
        
        if ewma_row:
            old_ewma = ewma_row[0]
            new_ewma = (EWMA_ALPHA * speed) + ((1 - EWMA_ALPHA) * old_ewma)
        else:
            new_ewma = speed
            
        cur.execute("""
            INSERT INTO public.traffic_live_ewma (h3_edge_index, ewma_speed, last_updated)
            VALUES (%s, %s, %s)
            ON CONFLICT (h3_edge_index) DO UPDATE SET ewma_speed = EXCLUDED.ewma_speed, last_updated = EXCLUDED.last_updated
        """, (edge_index, new_ewma, timestamp))
        
        # 5. Upsert Tier 2: Functional Resolution (8 Bins)
        cur.execute("""
            SELECT n, sum_speed, m2, sum_cos, sum_sin, t_digest_state
            FROM public.traffic_profile_8
            WHERE h3_edge_index = %s AND time_phase = %s
        """, (edge_index, time_phase))
        p8_row = cur.fetchone()
        
        if p8_row:
            n8, s8, m2_8, c8, si8, td8_state = p8_row
            td8 = pickle.loads(td8_state) if td8_state else TDigest()
        else:
            n8, s8, m2_8, c8, si8 = 0, 0.0, 0.0, 0.0, 0.0
            td8 = TDigest()
            
        n8, s8, m2_8, c8, si8, new_td8_state = calculate_new_stats(n8, s8, m2_8, c8, si8, speed, course, td8)
        
        cur.execute("""
            INSERT INTO public.traffic_profile_8 
            (h3_edge_index, time_phase, n, sum_speed, m2, sum_cos, sum_sin, t_digest_state)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (h3_edge_index, time_phase) DO UPDATE SET 
                n = EXCLUDED.n, sum_speed = EXCLUDED.sum_speed, m2 = EXCLUDED.m2,
                sum_cos = EXCLUDED.sum_cos, sum_sin = EXCLUDED.sum_sin, t_digest_state = EXCLUDED.t_digest_state
        """, (edge_index, time_phase, n8, s8, m2_8, c8, si8, new_td8_state))
        
        # 6. Upsert Tier 1: High Resolution (168 Bins)
        cur.execute("""
            SELECT n, sum_speed, m2, sum_cos, sum_sin, t_digest_state
            FROM public.traffic_profile_168
            WHERE h3_edge_index = %s AND hour_dow = %s
        """, (edge_index, hour_dow))
        p168_row = cur.fetchone()
        
        if p168_row:
            n168, s168, m2_168, c168, si168, td168_state = p168_row
            td168 = pickle.loads(td168_state) if td168_state else TDigest()
        else:
            n168, s168, m2_168, c168, si168 = 0, 0.0, 0.0, 0.0, 0.0
            td168 = TDigest()
            
        n168, s168, m2_168, c168, si168, new_td168_state = calculate_new_stats(n168, s168, m2_168, c168, si168, speed, course, td168)
        
        cur.execute("""
            INSERT INTO public.traffic_profile_168 
            (h3_edge_index, hour_dow, n, sum_speed, m2, sum_cos, sum_sin, t_digest_state)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (h3_edge_index, hour_dow) DO UPDATE SET 
                n = EXCLUDED.n, sum_speed = EXCLUDED.sum_speed, m2 = EXCLUDED.m2,
                sum_cos = EXCLUDED.sum_cos, sum_sin = EXCLUDED.sum_sin, t_digest_state = EXCLUDED.t_digest_state
        """, (edge_index, hour_dow, n168, s168, m2_168, c168, si168, new_td168_state))
        
        conn.commit()
        return "Edge processed successfully"
        
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cur.close()
