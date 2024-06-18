from flask import Flask, Blueprint, request, jsonify, g
from flask_cors import CORS
from flask_sqlalchemy import SQLAlchemy
import json
import time
import h3
from configparser import ConfigParser
import pandas as pd
from datetime import datetime, timedelta
from h3_cell_stats import calculate_statistics, bin_courses  # Assuming you have a separate module named statistics_functions.py
import numpy as np

# Initialize Flask app
app = Flask(__name__)
CORS(app)

# Load database configuration from config file
config = ConfigParser()
config.read('db_config.ini')

db_config = {
    'dbname': config.get('database', 'dbname'),
    'user': config.get('database', 'user'),
    'password': config.get('database', 'password'),
    'host': config.get('database', 'host'),
    'port': config.get('database', 'port')
}

# Configure SQLAlchemy with the database URL
app.config['SQLALCHEMY_DATABASE_URI'] = f"postgresql://{db_config['user']}:{db_config['password']}@{db_config['host']}:{db_config['port']}/{db_config['dbname']}"
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False

# Initialize SQLAlchemy
db = SQLAlchemy(app)

# Define your blueprint
blueprint = Blueprint('blueprint', __name__)

@blueprint.before_request
def before_request():
    g.start_time = time.time()

@blueprint.after_request
def after_request(response):
    total_duration = time.time() - g.start_time
    response.headers['X-Total-Response-Time'] = f"{total_duration:.6f}s"
    response.headers['Access-Control-Allow-Origin'] = '*'
    response.headers['Access-Control-Allow-Headers'] = 'Content-Type,Authorization'
    response.headers['Access-Control-Allow-Methods'] = 'GET,PUT,POST,DELETE,OPTIONS'
    print(f"Total response time: {total_duration:.6f}s")
    return response

# Test route
@blueprint.route('/test', methods=['GET'])
def test():
    return "test success"

class KalaMapsH3Stats(db.Model):
    __tablename__ = 'kalaMaps_h3_Stats'

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    h3_index = db.Column(db.String, index=True)
    device_id = db.Column(db.String, index=True)
    direction_bin = db.Column(db.String, index=True)
    num_points = db.Column(db.Integer)
    max_speed = db.Column(db.Float)
    min_speed = db.Column(db.Float)
    average_speed = db.Column(db.Float)
    std_dev_speed = db.Column(db.Float)
    variance_speed = db.Column(db.Float)
    percentile_25 = db.Column(db.Float)
    percentile_75 = db.Column(db.Float)
    iqr = db.Column(db.Float)
    skewness = db.Column(db.Float)
    kurtosis = db.Column(db.Float)
    range_speed = db.Column(db.Float)
    coefficient_of_variation = db.Column(db.Float)
    histogram = db.Column(db.Text)
    stats_creation_date = db.Column(db.DateTime)
    average_direction = db.Column(db.Float)

def get_direction_bin(course):
    if course is None:
        return '0-360'
    elif 0 <= course < 90:
        return '0-90'
    elif 45 <= course < 135:
        return '45-135'
    elif 90 <= course < 180:
        return '90-180'
    elif 135 <= course < 225:
        return '135-225'
    elif 180 <= course < 270:
        return '180-270'
    elif 225 <= course < 315:
        return '225-315'
    elif 270 <= course < 360:
        return '270-360'
    else:
        return '315-45'

def query_database(lat, lon, h3_cell_res, course):
    h3_index = h3.geo_to_h3(lat, lon, h3_cell_res)
    direction_bin = get_direction_bin(course)

    print(f"Querying database with H3 index: {h3_index} and direction bin: {direction_bin}")

    start_time = time.time()
    data = KalaMapsH3Stats.query.filter_by(h3_index=h3_index, direction_bin=direction_bin, device_id='ALL_DEVICES').first()
    db_response_time = time.time() - start_time

    if data:
        print(f"Data found in database: {data}")
        stats = {
            'num_points': data.num_points or 0,
            'min_speed': data.min_speed or 0.0,
            'max_speed': data.max_speed or 0.0,
            'average': data.average_speed or 0.0,
            'std_dev_speed': data.std_dev_speed or 0.0,
            'variance_speed': data.variance_speed or 0.0,
            '25th_percentile': data.percentile_25 or 0.0,
            '75th_percentile': data.percentile_75 or 0.0,
            'iqr': data.iqr or 0.0,
            'skewness': data.skewness or 0.0,
            'kurtosis': data.kurtosis or 0.0,
            'range': data.range_speed or 0.0,
            'coefficient_of_variation': data.coefficient_of_variation or 0.0,
            'histogram': data.histogram if isinstance(data.histogram, dict) else json.loads(data.histogram or '{}'),
            'stats_creation_date': data.stats_creation_date.strftime('%a, %d %b %Y %H:%M:%S GMT') if data.stats_creation_date else '',
            'average_direction': data.average_direction or 0.0,
            'db_response_time': f"{db_response_time:.6f}s"
        }
        return stats, db_response_time
    else:
        print("No data found in database. Querying tc_positions.")
        # Fetch data directly from tc_positions
        position_query = f'''
        SELECT tc.speed, tc.course
        FROM public."kalaMaps_h3_indexes" km
        JOIN public."tc_positions" tc ON km.tc_position_id = tc.id
        WHERE km.h3_{h3_cell_res} = '{h3_index}'
        '''
        positions_df = pd.read_sql_query(position_query, db.engine)

        if len(positions_df) > 0:
            print(f"Data found in tc_positions: {len(positions_df)} records")
            speeds = positions_df['speed'].values * 1.852  # Convert knots to km/h
            courses = positions_df['course'].values
            binned_stats = bin_courses(courses, speeds, bin_ranges={'0-360': (0, 360)})
            stats = calculate_statistics(speeds, courses, margin=False)

            # Replace NaN values with None
            for key, value in stats.items():
                if isinstance(value, float) and np.isnan(value):
                    stats[key] = None

            # Prepare the stats for response
            response_stats = {
                'num_points': stats['num_points'] or 0,
                'min_speed': stats['min_speed'] or 0.0,
                'max_speed': stats['max_speed'] or 0.0,
                'average': stats['average_speed'] or 0.0,
                'std_dev_speed': stats['std_dev_speed'] or 0.0,
                'variance_speed': stats['variance_speed'] or 0.0,
                '25th_percentile': stats['percentile_25'] or 0.0,
                '75th_percentile': stats['percentile_75'] or 0.0,
                'iqr': stats['iqr'] or 0.0,
                'skewness': stats['skewness'] or 0.0,
                'kurtosis': stats['kurtosis'] or 0.0,
                'range': stats['range_speed'] or 0.0,
                'coefficient_of_variation': stats['coefficient_of_variation'] or 0.0,
                'histogram': stats['histogram'] if isinstance(stats['histogram'], dict) else json.loads(stats['histogram'] or '{}'),
                'stats_creation_date': datetime.now().strftime('%a, %d %b %Y %H:%M:%S GMT'),
                'average_direction': stats['average_direction'] or 0.0,
                'db_response_time': f"{db_response_time:.6f}s"
            }

            return response_stats, db_response_time
        else:
            print("No data found in tc_positions.")
            return None, db_response_time


@blueprint.route('/query', methods=['GET'])
def query():
    lat = request.args.get('lat', type=float)
    lon = request.args.get('lon', type=float)
    course = request.args.get('course', type=int, default=None)
    h3_cell_res = 11  # Define a default H3 Cell Resolution

    if lat is None or lon is None:
        return jsonify({'error': 'Missing required parameters: lat and lon'}), 400

    data, db_response_time = query_database(lat, lon, h3_cell_res, course)
    if not data:
        return jsonify({'error': 'No data available for the provided parameters', 'db_response_time': f"{db_response_time:.6f}s"}), 404

    return jsonify(data)

# Register blueprint
app.register_blueprint(blueprint, url_prefix='/api')

if __name__ == '__main__':
    context = ('cert.pem', 'key.pem')  # Path to the SSL certificate and key files
    app.run(host='0.0.0.0', port=5000, ssl_context=context)
