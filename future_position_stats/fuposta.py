from flask import Flask, Blueprint, request, jsonify, g
from flask_cors import CORS
import json
import psycopg2
import numpy as np
from configparser import ConfigParser
from scipy import stats as sp_stats
import time

# Initialize Flask app
app = Flask(__name__)
CORS(app)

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

# Database query function
def query_database(lat, lon, box_size, course=None):
    conn = None
    db_start_time = time.time()
    try:
        conn = psycopg2.connect(**db_config)
        cur = conn.cursor()
        
        # Prepare query with conditional logic for course
        if course is None:
            query = """
            SELECT * FROM future_position_stats(%s, %s, %s)
            """
            cur.execute(query, (lat, lon, box_size))
        else:
            query = """
            SELECT * FROM future_position_stats(%s, %s, %s, %s)
            """
            cur.execute(query, (lat, lon, box_size, course))
        
        rows = cur.fetchall()
        
        results = []
        for row in rows:
            results.append({
                'fixtime': row[0],
                'speed_kmh': row[1],
                'course': row[2]
            })
        
        cur.close()
        db_end_time = time.time()
        return results, db_end_time - db_start_time
    except Exception as e:
        print(f"Error: {e}")
    finally:
        if conn is not None:
            conn.close()


    

def calculate_statistics(data):
    if not data:
        return {
            'max': None,
            'min': None,
            'average': None,
            'std_dev': None,
            'variance': None,
            '25th_percentile': None,
            '75th_percentile': None,
            'iqr': None,
            'skewness': None,
            'kurtosis': None,
            'range': None,
            'coefficient_of_variation': None,
            'num_points': 0,  # Number of points used
            'histogram': None
        }

    speeds = [entry['speed_kmh'] for entry in data]

    if not speeds:
        return {
            'max': None,
            'min': None,
            'average': None,
            'std_dev': None,
            'variance': None,
            '25th_percentile': None,
            '75th_percentile': None,
            'iqr': None,
            'skewness': None,
            'kurtosis': None,
            'range': None,
            'coefficient_of_variation': None,
            'num_points': 0,  # Number of points used
            'histogram': None
        }

    # Calculate 2.5th and 97.5th percentiles
    lower_bound = np.percentile(speeds, 2.5)
    upper_bound = np.percentile(speeds, 97.5)

    # Filter speeds within the 95% range
    filtered_speeds = [speed for speed in speeds if lower_bound <= speed <= upper_bound]

    # Return safe defaults if filtered_speeds is empty
    if not filtered_speeds:
        return {
            'max': None,
            'min': None,
            'average': None,
            'std_dev': None,
            'variance': None,
            '25th_percentile': None,
            '75th_percentile': None,
            'iqr': None,
            'skewness': None,
            'kurtosis': None,
            'range': None,
            'coefficient_of_variation': None,
            'num_points': 0,  # Number of points used
            'histogram': None
        }

    histogram = {}
    if len(filtered_speeds) > 60:
        # Calculate histogram
        hist, bin_edges = np.histogram(filtered_speeds, bins=50)

        # Calculate the middle value of each bin
        bin_middles = [(bin_edges[i] + bin_edges[i+1]) / 2 for i in range(len(hist))]

        # Create histogram dictionary with middle values
        histogram = {f"{bin_middles[i]:.2f}": int(hist[i]) for i in range(len(hist))}

        # Sort the histogram by numeric keys
        histogram = dict(sorted(histogram.items(), key=lambda item: float(item[0])))

    mean_speed = np.mean(filtered_speeds)
    std_dev_speed = np.std(filtered_speeds)

    # Calculate the coefficient of variation only if mean_speed is not zero
    if mean_speed != 0:
        coefficient_of_variation = std_dev_speed / mean_speed
    else:
        coefficient_of_variation = None

    statistics = {
        'max': np.max(filtered_speeds),
        'min': np.min(filtered_speeds),
        'average': mean_speed,
        'std_dev': std_dev_speed,
        'variance': np.var(filtered_speeds),
        '25th_percentile': np.percentile(filtered_speeds, 25),
        '75th_percentile': np.percentile(filtered_speeds, 75),
        'iqr': np.percentile(filtered_speeds, 75) - np.percentile(filtered_speeds, 25),
        'skewness': sp_stats.skew(filtered_speeds),
        'kurtosis': sp_stats.kurtosis(filtered_speeds),
        'range': np.max(filtered_speeds) - np.min(filtered_speeds),
        'coefficient_of_variation': coefficient_of_variation,
        'num_points': len(filtered_speeds),  # Number of points used
        'histogram': histogram
    }
    return statistics



@blueprint.route('/query', methods=['GET'])
def query():
    lat = request.args.get('lat', type=float)
    lon = request.args.get('lon', type=float)
    course = request.args.get('course', type=int, default=None)
    box_size = 100  # Define a default box size if not provided

    if lat is None or lon is None:
        return jsonify({'error': 'Missing required parameters: lat and lon'}), 400

    data, db_response_time = query_database(lat, lon, box_size, course)
    if not data:
        return jsonify({'error': 'No data available for the provided parameters', 'db_response_time': f"{db_response_time:.6f}s"}), 404

    stats = calculate_statistics(data)
    stats['db_response_time'] = f"{db_response_time:.6f}s"
    return jsonify(stats)


# Register blueprint
app.register_blueprint(blueprint, url_prefix='/api')

if __name__ == '__main__':
    context = ('cert.pem', 'key.pem')  # Path to the SSL certificate and key files
    app.run(host='0.0.0.0', port=5000, ssl_context=context)
