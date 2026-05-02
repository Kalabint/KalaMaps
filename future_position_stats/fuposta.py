import time

from flask import Flask, g, jsonify
from flask_cors import CORS

from bp_query import bp_query
from bp_route_eta import bp_route_eta
from bp_reachability import bp_reachability
from bp_predict_path import bp_predict_path

VERSION = '2.0.0'

app = Flask(__name__)
CORS(app)


@app.before_request
def before_request():
    g.start_time = time.time()


@app.after_request
def after_request(response):
    elapsed = time.time() - g.start_time
    response.headers['X-Total-Response-Time'] = f'{elapsed:.6f}s'
    response.headers['Access-Control-Allow-Origin'] = '*'
    response.headers['Access-Control-Allow-Headers'] = 'Content-Type,Authorization'
    response.headers['Access-Control-Allow-Methods'] = 'GET,PUT,POST,DELETE,OPTIONS'
    return response


@app.route('/api/test')
def test():
    return 'test success'


@app.route('/api/version')
def version():
    return jsonify({'version': VERSION})


app.register_blueprint(bp_query,        url_prefix='/api')
app.register_blueprint(bp_route_eta,    url_prefix='/api')
app.register_blueprint(bp_reachability, url_prefix='/api')
app.register_blueprint(bp_predict_path, url_prefix='/api')

if __name__ == '__main__':
    app.run(host='0.0.0.0', port=5000)
