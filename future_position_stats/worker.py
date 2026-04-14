import time
import psycopg2
from pipeline_worker import process_and_store
import os

db_config = {
    'dbname': os.environ.get('POSTGRES_DB', 'traccar_db'),
    'user': os.environ.get('POSTGRES_USER', 'kalamaps_user'),
    'password': os.environ.get('POSTGRES_PASSWORD', 'kalaMaps'),
    'host': os.environ.get('POSTGRES_HOST', 'kalamaps_postgis'),
    'port': os.environ.get('POSTGRES_PORT', '5432')
}

def get_db_connection():
    return psycopg2.connect(**db_config)

def poll_new_positions():
    """
    Polls tc_positions for new records and processes them through the O(1) pipeline.
    """
    print("Worker process starting...", flush=True)
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        
        # Create tracking table for the worker
        cur.execute("""
            CREATE TABLE IF NOT EXISTS public.pipeline_worker_state (
                worker_id VARCHAR(50) PRIMARY KEY,
                last_processed_id BIGINT DEFAULT 0
            )
        """)
        conn.commit()
        
        cur.execute("SELECT last_processed_id FROM public.pipeline_worker_state WHERE worker_id = 'main_poller'")
        row = cur.fetchone()
        last_id = row[0] if row else 0
        
        if not row:
            cur.execute("INSERT INTO public.pipeline_worker_state (worker_id, last_processed_id) VALUES ('main_poller', 0)")
            conn.commit()
            
        print(f"Starting poller from ID {last_id}", flush=True)
        
        while True:
            cur.execute("""
                SELECT id, deviceid, latitude, longitude, speed, course, fixtime
                FROM public.tc_positions
                WHERE id > %s
                ORDER BY id ASC
                LIMIT 1000
            """, (last_id,))
            
            rows = cur.fetchall()
            
            if not rows:
                time.sleep(5)
                continue
                
            for row in rows:
                pos_id, device_id, lat, lon, speed_knots, course, fixtime = row
                
                speed_kmh = speed_knots * 1.852 if speed_knots is not None else 0.0
                
                point_data = {
                    'device_id': str(device_id),
                    'lat': lat,
                    'lon': lon,
                    'speed': speed_kmh,
                    'course': course,
                    'timestamp': fixtime
                }
                
                try:
                    process_and_store(conn, point_data)
                except Exception as e:
                    print(f"Error processing point {pos_id}: {e}", flush=True)
                    conn.rollback()
                    
                last_id = pos_id
                
            # Update tracking state
            cur.execute("UPDATE public.pipeline_worker_state SET last_processed_id = %s WHERE worker_id = 'main_poller'", (last_id,))
            conn.commit()
            print(f"Processed up to ID {last_id}", flush=True)
            
    except Exception as e:
        print(f"Worker crashed: {e}", flush=True)

if __name__ == '__main__':
    poll_new_positions()
