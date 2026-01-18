from sqlalchemy import create_engine, select, update, insert, Column, Float, String, Integer, DateTime, BigInteger, text, inspect
from sqlalchemy.orm import sessionmaker, declarative_base
import pandas as pd
import numpy as np
import scipy.stats as sp_stats
import json
from datetime import datetime, timedelta
from concurrent.futures import ThreadPoolExecutor, as_completed
from configparser import ConfigParser
import os

Base = declarative_base()

# Load database configuration from config file
config = ConfigParser()
config.read('db_config.ini')

db_config = {
    'dbname': config.get('database', 'dbname'),
    'user': config.get('database', 'user'),
    'password': os.environ.get('POSTGRES_PASSWORD', config.get('database', 'password')),
    'host': config.get('database', 'host'),
    'port': config.get('database', 'port')
}

# PostgreSQL connection details
db_url = f"postgresql://{db_config['user']}:{db_config['password']}@{db_config['host']}:{db_config['port']}/{db_config['dbname']}"
engine = create_engine(db_url)
Session = sessionmaker(bind=engine)

# Define bin ranges
bin_ranges = {
    '0-90': (0, 90),
    '45-135': (45, 135),
    '90-180': (90, 180),
    '135-225': (135, 225),
    '180-270': (180, 270),
    '225-315': (225, 315),
    '270-360': (270, 360),
    '315-45': (315, 45),
    '0-360': (0, 360)
}

class KalaMapsH3Stats(Base):
    __tablename__ = 'kalaMaps_h3_Stats'
    id = Column(Integer, primary_key=True, autoincrement=True)
    h3_index = Column('h3_index', String)
    device_id = Column('device_id', String)  # Ensure device_id can be a string
    direction_bin = Column('direction_bin', String)
    num_points = Column('num_points', Integer)
    max_speed = Column('max_speed', Float)
    min_speed = Column('min_speed', Float)
    average_speed = Column('average_speed', Float)
    std_dev_speed = Column('std_dev_speed', Float)
    variance_speed = Column('variance_speed', Float)
    percentile_25 = Column('percentile_25', Float)
    percentile_75 = Column('percentile_75', Float)
    iqr = Column('iqr', Float)
    skewness = Column('skewness', Float)
    kurtosis = Column('kurtosis', Float)
    range_speed = Column('range_speed', Float)
    coefficient_of_variation = Column('coefficient_of_variation', Float)
    histogram = Column('histogram', String)
    stats_creation_date = Column('stats_creation_date', DateTime)
    average_direction = Column('average_direction', Float)

Base.metadata.create_all(engine)

# Function to check if table exists
def table_exists(table_name):
    inspector = inspect(engine)
    return inspector.has_table(table_name)

# Function to create kalaMaps_h3_indexes table if it doesn't exist
def create_h3_indexes_table():
    if not table_exists('kalaMaps_h3_indexes'):
        print("Creating kalaMaps_h3_indexes table...")
        create_table_sql = '''
        CREATE TABLE IF NOT EXISTS public."kalaMaps_h3_indexes" (
            id BIGSERIAL PRIMARY KEY,
            tc_position_id BIGINT,
            h3_3 VARCHAR(20),
            h3_5 VARCHAR(20),
            h3_6 VARCHAR(20),
            h3_8 VARCHAR(20),
            h3_9 VARCHAR(20),
            h3_10 VARCHAR(20),
            h3_11 VARCHAR(20),
            h3_13 VARCHAR(20),
            CONSTRAINT fk_tc_position
                FOREIGN KEY(tc_position_id) 
                REFERENCES public.tc_positions(id)
                ON DELETE CASCADE
        );
        
        CREATE INDEX IF NOT EXISTS idx_h3_indexes_tc_position_id ON public."kalaMaps_h3_indexes"(tc_position_id);
        CREATE INDEX IF NOT EXISTS idx_h3_indexes_h3_3 ON public."kalaMaps_h3_indexes"(h3_3);
        CREATE INDEX IF NOT EXISTS idx_h3_indexes_h3_5 ON public."kalaMaps_h3_indexes"(h3_5);
        CREATE INDEX IF NOT EXISTS idx_h3_indexes_h3_6 ON public."kalaMaps_h3_indexes"(h3_6);
        CREATE INDEX IF NOT EXISTS idx_h3_indexes_h3_8 ON public."kalaMaps_h3_indexes"(h3_8);
        CREATE INDEX IF NOT EXISTS idx_h3_indexes_h3_9 ON public."kalaMaps_h3_indexes"(h3_9);
        CREATE INDEX IF NOT EXISTS idx_h3_indexes_h3_10 ON public."kalaMaps_h3_indexes"(h3_10);
        CREATE INDEX IF NOT EXISTS idx_h3_indexes_h3_11 ON public."kalaMaps_h3_indexes"(h3_11);
        CREATE INDEX IF NOT EXISTS idx_h3_indexes_h3_13 ON public."kalaMaps_h3_indexes"(h3_13);
        '''
        
        with engine.connect() as conn:
            conn.execute(text(create_table_sql))
            conn.commit()
        print("kalaMaps_h3_indexes table created successfully.")
    else:
        print("kalaMaps_h3_indexes table already exists.")

# Function to populate h3_indexes table from tc_positions if empty
def populate_h3_indexes_table():
    try:
        # Check if h3 module is available
        import h3
    except ImportError:
        print("ERROR: h3 module not found. Please install it: pip install h3")
        return
    
    with engine.connect() as conn:
        # Check if table has data
        result = conn.execute(text('SELECT COUNT(*) FROM public."kalaMaps_h3_indexes"'))
        count = result.scalar()
        
        if count == 0:
            print("kalaMaps_h3_indexes table is empty. Populating from tc_positions...")
            
            # Get positions that don't have h3 indexes yet
            positions_query = '''
            SELECT id, latitude, longitude 
            FROM public.tc_positions 
            WHERE id NOT IN (SELECT tc_position_id FROM public."kalaMaps_h3_indexes" WHERE tc_position_id IS NOT NULL)
            LIMIT 10000
            '''
            
            positions_df = pd.read_sql_query(positions_query, engine)
            
            if len(positions_df) > 0:
                print(f"Processing {len(positions_df)} positions...")
                
                # Calculate H3 indexes for each position
                h3_data = []
                for _, row in positions_df.iterrows():
                    lat, lon = row['latitude'], row['longitude']
                    h3_indexes = {
                        'tc_position_id': row['id'],
                        'h3_3': h3.geo_to_h3(lat, lon, 3),
                        'h3_5': h3.geo_to_h3(lat, lon, 5),
                        'h3_6': h3.geo_to_h3(lat, lon, 6),
                        'h3_8': h3.geo_to_h3(lat, lon, 8),
                        'h3_9': h3.geo_to_h3(lat, lon, 9),
                        'h3_10': h3.geo_to_h3(lat, lon, 10),
                        'h3_11': h3.geo_to_h3(lat, lon, 11),
                        'h3_13': h3.geo_to_h3(lat, lon, 13)
                    }
                    h3_data.append(h3_indexes)
                
                # Bulk insert
                h3_df = pd.DataFrame(h3_data)
                h3_df.to_sql('kalaMaps_h3_indexes', engine, if_exists='append', index=False)
                print(f"Successfully populated {len(h3_data)} H3 index records.")
            else:
                print("No positions found to process.")
        else:
            print(f"kalaMaps_h3_indexes table already has {count} records.")

def calculate_statistics(filtered_speeds, filtered_courses, margin=True):
    if len(filtered_speeds) == 0:
        return None

    if margin:
       lower_bound = np.percentile(filtered_speeds, 2.5)
       upper_bound = np.percentile(filtered_speeds, 97.5)
       filtered_speeds = filtered_speeds[(filtered_speeds >= lower_bound) & (filtered_speeds <= upper_bound)]

    histogram = {}
    if len(filtered_speeds) > 60:
        hist, bin_edges = np.histogram(filtered_speeds, bins=50)
        bin_middles = [(bin_edges[i] + bin_edges[i+1]) / 2 for i in range(len(hist))]
        histogram = {f"{bin_middles[i]:.2f}": int(hist[i]) for i in range(len(hist))}
        histogram = dict(sorted(histogram.items(), key=lambda item: float(item[0])))

    mean_speed = round(np.mean(filtered_speeds), 2) if len(filtered_speeds) > 0 else None
    std_dev_speed = round(np.std(filtered_speeds), 2) if len(filtered_speeds) > 0 else None
    coefficient_of_variation = round(std_dev_speed / mean_speed, 2) if mean_speed and mean_speed != 0 else None

    if len(filtered_courses) > 0:
        radians = np.deg2rad(filtered_courses)
        unit_vectors = np.column_stack((np.cos(radians), np.sin(radians)))
        mean_vector = np.mean(unit_vectors, axis=0)
        average_direction = (np.arctan2(mean_vector[1], mean_vector[0]) * 180 / np.pi) % 360
    else:
        average_direction = None

    statistics = {
        'max_speed': round(np.max(filtered_speeds), 2) if len(filtered_speeds) > 0 else None,
        'min_speed': round(np.min(filtered_speeds), 2) if len(filtered_speeds) > 0 else None,
        'average_speed': mean_speed,
        'std_dev_speed': std_dev_speed,
        'variance_speed': round(np.var(filtered_speeds), 2) if len(filtered_speeds) > 0 else None,
        'percentile_25': round(np.percentile(filtered_speeds, 25), 2) if len(filtered_speeds) > 0 else None,
        'percentile_75': round(np.percentile(filtered_speeds, 75), 2) if len(filtered_speeds) > 0 else None,
        'iqr': round(np.percentile(filtered_speeds, 75) - np.percentile(filtered_speeds, 25), 2) if len(filtered_speeds) > 0 else None,
        'skewness': round(sp_stats.skew(filtered_speeds), 2) if len(filtered_speeds) > 0 else None,
        'kurtosis': round(sp_stats.kurtosis(filtered_speeds), 2) if len(filtered_speeds) > 0 else None,
        'range_speed': round(np.max(filtered_speeds) - np.min(filtered_speeds), 2) if len(filtered_speeds) > 0 else None,
        'coefficient_of_variation': coefficient_of_variation,
        'num_points': len(filtered_speeds),
        'histogram': json.dumps(histogram),
        'average_direction': round(average_direction, 2) if average_direction is not None else None
    }
    return statistics

def bin_courses(courses, speeds, bin_ranges):
    binned_stats = {}
    for bin_name, (start, end) in bin_ranges.items():
        if start < end:
            mask = (courses >= start) & (courses < end)
        else:
            mask = (courses >= start) | (courses < end)
        filtered_speeds = speeds[mask]
        filtered_courses = courses[mask]
        stats = calculate_statistics(filtered_speeds, filtered_courses, margin=True)
        if stats:
            binned_stats[bin_name] = stats
    return binned_stats

def process_data(index, device_id, speeds, courses, bin_ranges, stats_function, resolution):
    session = Session()
    binned_stats = stats_function(courses, speeds, bin_ranges)
    for bin_name, stats in binned_stats.items():
        stats['h3_index'] = index
        stats['device_id'] = str(device_id)
        stats['direction_bin'] = bin_name
        stats['stats_creation_date'] = datetime.now()

        select_stmt = select(KalaMapsH3Stats).where(
            (KalaMapsH3Stats.h3_index == index) &
            (KalaMapsH3Stats.device_id == str(device_id)) &
            (KalaMapsH3Stats.direction_bin == bin_name)
        )
        existing_record = session.execute(select_stmt).fetchone()

        if existing_record is None:
            insert_stmt = insert(KalaMapsH3Stats).values(stats)
            session.execute(insert_stmt)
        else:
            if device_id != 'ALL_DEVICES':
                last_entry_query = f'''
                SELECT MAX(tc.fixtime)
                FROM public."kalaMaps_h3_indexes" km
                JOIN public."tc_positions" tc ON km.tc_position_id = tc.id
                WHERE km.{resolution} = '{index}' AND tc.deviceid = {device_id}
                '''
                last_entry_time = pd.read_sql_query(last_entry_query, engine).iloc[0, 0]

                if last_entry_time is not None and (datetime.now() - last_entry_time).days >= minimum_data_age_limit:
                    update_stmt = update(KalaMapsH3Stats).where(
                        (KalaMapsH3Stats.h3_index == index) &
                        (KalaMapsH3Stats.device_id == str(device_id)) &
                        (KalaMapsH3Stats.direction_bin == bin_name)
                    ).values(stats)
                    session.execute(update_stmt)
            else:
                update_stmt = update(KalaMapsH3Stats).where(
                    (KalaMapsH3Stats.h3_index == index) &
                    (KalaMapsH3Stats.device_id == str(device_id)) &
                    (KalaMapsH3Stats.direction_bin == bin_name)
                ).values(stats)
                session.execute(update_stmt)

    session.commit()
    session.close()

def fetch_and_process_data(index, device_id, resolution):
    print(f"Processing H3 Resolution {resolution} index: {index}, Device ID: {device_id}")
    session = Session()
    select_stmt = select(KalaMapsH3Stats.stats_creation_date).where(
        (KalaMapsH3Stats.h3_index == index) &
        (KalaMapsH3Stats.device_id == str(device_id))
    )
    result = session.execute(select_stmt).fetchone()
    session.close()

    if result is None or result[0] is None or result[0] < older_than_X_to_update:
        print(f"Fetching data for H3 index: {index}, Device ID: {device_id}")
        position_query = f'''
        SELECT tc.speed, tc.course
        FROM public."kalaMaps_h3_indexes" km
        JOIN public."tc_positions" tc ON km.tc_position_id = tc.id
        WHERE km.{resolution} = '{index}' AND tc.deviceid = '{device_id}'
        '''
        positions_df = pd.read_sql_query(position_query, engine)

        if len(positions_df) > 50:
            print(f"Calculating statistics for H3 index: {index}, Device ID: {device_id}")
            speeds = positions_df['speed'].values * 1.852
            courses = positions_df['course'].values
            process_data(index, device_id, speeds, courses, bin_ranges, bin_courses, resolution)

            if device_id != 'ALL_DEVICES':
                session = Session()
                select_stmt = select(KalaMapsH3Stats.stats_creation_date).where(
                    (KalaMapsH3Stats.h3_index == index) &
                    (KalaMapsH3Stats.device_id == 'ALL_DEVICES')
                )
                result_all_devices = session.execute(select_stmt).fetchone()
                session.close()
                if result_all_devices is None or result_all_devices[0] is None or result_all_devices[0] < older_than_X_to_update:
                    print(f"Calculating aggregated statistics for H3 index: {index}")
                    agg_position_query = f'''
                    SELECT tc.speed, tc.course
                    FROM public."kalaMaps_h3_indexes" km
                    JOIN public."tc_positions" tc ON km.tc_position_id = tc.id
                    WHERE km.{resolution} = '{index}'
                    '''
                    agg_positions_df = pd.read_sql_query(agg_position_query, engine)
                    agg_speeds = agg_positions_df['speed'].values
                    agg_courses = agg_positions_df['course'].values
                    process_data(index, 'ALL_DEVICES', agg_speeds, agg_courses, bin_ranges, bin_courses, resolution)

# Usage in main script
resolutions = ['h3_13', 'h3_11', 'h3_10', 'h3_9', 'h3_8', 'h3_6']
older_than_X_to_update = datetime.now() - timedelta(days=2)
minimum_data_age_limit = 3

def main():
    # Ensure tables exist before processing
    print("Checking and creating required tables...")
    create_h3_indexes_table()
    populate_h3_indexes_table()
    
    # Check if we have data to process
    with engine.connect() as conn:
        result = conn.execute(text('SELECT COUNT(*) FROM public."kalaMaps_h3_indexes"'))
        h3_count = result.scalar()
        
        if h3_count == 0:
            print("ERROR: No H3 index data available. Please populate kalaMaps_h3_indexes table first.")
            return
    
    print(f"Found {h3_count} H3 index records. Starting statistics calculation...")
    
    for resolution in resolutions:
        print(f"Processing resolution: {resolution}")
        query = f'''
        SELECT {resolution} AS h3_index, tc.deviceid
        FROM public."kalaMaps_h3_indexes" km
        JOIN public."tc_positions" tc ON km.tc_position_id = tc.id
        GROUP BY {resolution}, tc.deviceid
        HAVING COUNT(*) > 50
        '''
        indexes_df = pd.read_sql_query(query, engine)
        deduplicated_h3_indexes = indexes_df[['h3_index', 'deviceid']].drop_duplicates()
        
        print(f"Found {len(deduplicated_h3_indexes)} unique H3 indexes at resolution {resolution}")

        with ThreadPoolExecutor(max_workers=10) as executor:
            futures = [executor.submit(fetch_and_process_data, index, device_id, resolution) for index, device_id in deduplicated_h3_indexes.itertuples(index=False)]
            for future in as_completed(futures):
                future.result()

if __name__ == "__main__":
    main()
