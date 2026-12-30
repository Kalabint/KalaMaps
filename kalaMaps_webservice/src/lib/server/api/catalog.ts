/**
 * Everything an access key may call: method + SvelteKit route id. The list is both
 * the enforcement (security/apiKeyAuth.ts refuses the rest) and the source of
 * /api/openapi.json (openapi.ts), so the two cannot disagree. A route added to the
 * app is closed to keys until it is listed here.
 *
 * Only endpoints that read or compute belong here: nothing that writes, queues a
 * job, starts work for admins, or returns secrets.
 */
import { HEAT_DEFAULTS } from '$lib/utils/heatGrid';

export interface Param {
	name: string;
	type: 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object';
	required?: boolean;
	description: string;
}

/** Answer fields: name to "what it is" (unit included), or a nested object of them. */
export interface Fields {
	[name: string]: string | Fields | [Fields];
}

export interface Endpoint {
	method: 'GET' | 'POST';
	/** event.route.id of the handler. */
	route: string;
	summary: string;
	/** Path parameters, one per [name] in the route. */
	path?: Param[];
	query?: Param[];
	/** JSON body properties (POST). */
	body?: Param[];
	/** Main fields of the answer; an array of one object for a list answer. */
	answer: Fields | [Fields] | string;
	/** Answer content type where it is not JSON. */
	media?: string;
	/** The only values of a path parameter a key may ask for. */
	only?: Record<string, readonly string[]>;
}

export const MCP_ROUTE = '/(protected)/api/mcp';
export const OBSERVATIONS_ROUTE = '/(protected)/api/observations';

const p = (name: string, type: Param['type'], description: string): Param => ({
	name,
	type,
	description
});
const req = (name: string, type: Param['type'], description: string): Param => ({
	...p(name, type, description),
	required: true
});

const DEVICE = req('device', 'string', 'serverId:deviceId, as /api/devices lists them');
const FROM = req('from', 'string', 'Start, ISO 8601 with offset');
const TO = req('to', 'string', 'End, ISO 8601 with offset');
const TZ = p('tz', 'string', 'IANA time zone for local days; default the server zone');
const DAYS = p('days', 'integer', 'Window of local days ending today, 1..31, default 7');
const ALL_DAYS = p('days', 'integer', 'Window of local days ending today, from 1, default 7');
const SERVER = p('server', 'string', 'serverId, when several servers carry the device id');
const DEVICE_IDS = p('device_ids', 'string', 'Comma list of serverId:deviceId');
const LAT = req('lat', 'number', 'Latitude, degrees');
const LON = req('lon', 'number', 'Longitude, degrees');
const COORDS = req('coords', 'array', 'Line as [[lon, lat], ...], at least 2 points');
const HOUR = p('hour', 'integer', 'Hour of day in UTC, 0..23; omitted: all hours');

const DRIVE: Fields = {
	day: 'Local start day',
	startedAt: 'Epoch ms',
	endedAt: 'Epoch ms',
	durationS: 'Seconds',
	distanceM: 'Metres',
	maxKmh: 'km/h',
	startLat: 'Degrees',
	startLon: 'Degrees',
	endLat: 'Degrees',
	endLon: 'Degrees',
	cut: 'true: the drive runs past what was read'
};

export const ENDPOINTS: readonly Endpoint[] = [
	{
		method: 'GET',
		route: '/api/health',
		summary: 'Process metrics (Prometheus text)',
		answer: 'Uptime and memory of the web service',
		media: 'text/plain'
	},
	{
		method: 'GET',
		route: '/(protected)/api/openapi.json',
		summary: 'This description',
		answer: 'OpenAPI 3.1 document'
	},
	{
		method: 'POST',
		route: MCP_ROUTE,
		summary: 'Model Context Protocol server (streamable HTTP, key only)',
		body: [
			req('jsonrpc', 'string', '"2.0"'),
			req('method', 'string', 'MCP method'),
			p('id', 'integer', 'Absent for a notification'),
			p('params', 'object', 'Method parameters')
		],
		answer: { jsonrpc: '"2.0"', id: 'Request id', result: 'On success', error: 'On failure' }
	},
	{
		method: 'GET',
		route: '/(protected)/api/devices',
		summary: 'Devices the key owner may see',
		answer: [
			{
				serverId: 'Server of the device',
				id: 'Device id, unique within a server only',
				name: 'Name',
				disabled: 'Disabled at its source',
				lastFixtime: 'Last contact, ISO 8601; null if never',
				category: 'Kind of vehicle or person; absent if none',
				model: 'Absent if none'
			}
		]
	},
	{
		method: 'GET',
		route: '/(protected)/api/devices/[id]/last',
		summary: 'Newest stored fix of a device',
		path: [req('id', 'integer', 'Device id')],
		query: [SERVER],
		answer: {
			serverId: 'Server',
			deviceId: 'Device id',
			fix: {
				ts: 'Epoch ms',
				ageS: 'Seconds since the fix',
				lat: 'Degrees',
				lon: 'Degrees',
				speedKmh: 'km/h to 0.1, or null',
				courseDeg: 'Degrees or null',
				altitudeM: 'Metres or null',
				accuracyM: 'Metres or null',
				satTs:
					'Epoch ms of the newest fix in the position buffer that does not report 0 satellites, or null when none of its newest 20,000 does'
			}
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/devices/[id]/parked',
		summary: 'Since when a standing device has been where it is',
		path: [req('id', 'integer', 'Device id')],
		query: [SERVER],
		answer: {
			serverId: 'Server',
			deviceId: 'Device id',
			parked: {
				since: 'Epoch ms of the arrival; parked is null while the device moves or when unknown',
				lat: 'Degrees',
				lon: 'Degrees'
			},
			moving: 'true when it arrived too recently to be parked; false with parked null: unknown'
		}
	},
	{
		method: 'GET',
		route: OBSERVATIONS_ROUTE,
		summary:
			'Every stored observation of a device as stored, streamed or in pages; a key: 20 a minute, one answer at a time',
		query: [
			DEVICE,
			p('from', 'string', 'Start, ISO 8601 with offset, included; omitted: the first'),
			p('to', 'string', 'End, ISO 8601 with offset, included; omitted: the last'),
			p('table', 'string', '"raw" (km_positions) or "pruned" (km_pruned) alone; omitted: both'),
			p('reconstructed', 'integer', '1: also the archive value notes, as records of their own'),
			p('every', 'integer', 'Sampling, only when given: every n-th observation'),
			p('limit', 'integer', 'Observations of one page, any number; omitted: all'),
			p('after', 'string', 'Cursor of the last record of the page before')
		],
		media: 'application/x-ndjson',
		answer:
			'NDJSON, one record a line: position (server_id, deviceid, id, stored_in, fixtime, lon, lat, altitude, accuracy, course, speed_kn, attributes or attributes_text, of km_positions gps_error and ingested_at, of km_pruned d_log2, t_log2 and skipped_points), reconstructed, and last end (more, after)'
	},
	{
		method: 'GET',
		route: '/(protected)/api/places',
		summary: 'Places the key owner has named',
		answer: {
			places: [
				{
					id: 'Place id',
					name: 'Name',
					icon: 'home, work, school, shopping, sports, family or place',
					lat: 'Degrees',
					lon: 'Degrees',
					radiusM: 'Metres'
				}
			]
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/places/dismissed',
		summary: 'Found places the key owner has dismissed',
		answer: {
			dismissed: [{ id: 'Dismissal id', lat: 'Degrees', lon: 'Degrees', radiusM: 'Metres' }]
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/places/stays',
		summary: 'The stays of one device between its drives, for finding its places',
		query: [DEVICE, FROM, TO],
		answer: {
			stays:
				'Rows [lon, lat, arrived, left, insideS, drive, until]: epoch ms or null where unknown; insideS is seconds inside [from, to); drive is the start of the drive that ended there; until is left, or the newest position while still there, at most to'
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/drives',
		summary: 'Drives of one device that start in [from, to), newest first',
		query: [DEVICE, FROM, TO, TZ],
		answer: { drives: [DRIVE] }
	},
	{
		method: 'GET',
		route: '/(protected)/api/drives/series',
		summary:
			'Columns of one drive for its chart, at most 24 h, one row per instant (rows at one time are combined): speed, height, body and engine values',
		query: [
			DEVICE,
			FROM,
			TO,
			p('more', 'integer', '1: also the columns of `others`'),
			p('only', 'string', 'alarms: answer {alarms} alone')
		],
		answer: {
			t: 'Epoch ms per row',
			kmh: 'km/h per row',
			height: 'Metres',
			heartRate: 'bpm; like every column, only where the positions have it',
			rpm: 'Where the tracker sends it',
			note: '1 on a point from a value note: only the noted values are set',
			others: 'Names of the other numbers the positions carry',
			more: 'With more=1: a column per name in others',
			alarms:
				'Where the drive has any: {t, alarm, kmh, lat, lon, noted}, one per alarm, earliest first'
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/drives/compare',
		summary: 'One drive against earlier passes of the same route; null when too short',
		query: [DEVICE, FROM, TO],
		answer: {
			n: 'Earlier passes matched',
			thisMin: 'Minutes over the shared stretch',
			usualMin: 'Median pass, minutes, or null',
			fasterThan: 'Passes this drive beat',
			paceKmh: 'Median moving speed, km/h'
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/drives/stats',
		summary: 'Totals of one drive at full detail, at most 72 h; stats null under two fixes',
		query: [DEVICE, FROM, TO],
		answer: {
			stats: {
				points: 'Stored fixes in the window',
				distanceKm: 'km',
				durationS: 'Seconds from the first fix to the last',
				movingS: 'Seconds',
				maxKmh: 'km/h',
				avgKmh: 'km/h over the duration',
				avgMovingKmh: 'km/h over the moving time'
			}
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/drives/timeline',
		summary: 'Every local day with activity in the device history',
		query: [DEVICE, TZ],
		answer: { today: 'Local day', days: 'List of [day, relative activity]' }
	},
	{
		method: 'GET',
		route: '/(protected)/api/review',
		summary: 'A month, a year or all of one device: totals, the period before, days and hours',
		query: [DEVICE, req('period', 'string', 'YYYY-MM, YYYY or all (the whole record)'), TZ],
		answer: {
			from: 'First local day',
			to: 'Last local day',
			running: 'true: the period is not over',
			since: 'First day on record',
			figures: {
				distanceM: 'Metres',
				drives: 'Count',
				drivingS: 'Seconds, sum of the drives',
				daysDriven: 'Count',
				longest: DRIVE,
				farthestM: 'Metres from the usual place, or null',
				newCells: 'H3 res-9 cells first visited, or null',
				busiest: { day: 'Local day', distanceM: 'Metres', drives: 'Count' }
			},
			before:
				'The period before as figures, to the same day and time while running; null for all and unless recorded whole',
			days: '[day, metres, first drive or null] per day with data',
			hours: 'weekday and weekend: days, and seconds moving per local hour',
			usualPlace: '[lon, lat] where drives start and end most often; null without drives',
			stays: {
				at: '[lon, lat] where the device stood between drives',
				arrived: 'Epoch ms; null: no drive on record ends here',
				left: 'Epoch ms; null: still there, or left without a record',
				drive: 'Start of the drive that ended here, epoch ms, or null',
				running: 'true: still there at the newest position',
				until: 'Epoch ms it is counted to: left, or the newest position while running; or null',
				lengthS: 'Seconds from arrived to until; null unless both are known',
				insideS: 'The part of those inside the period'
			}
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/review/track',
		summary: 'The ways of a month, a year or all, from a coarse tier',
		query: [
			DEVICE,
			req('period', 'string', 'YYYY-MM, YYYY or all (the whole record)'),
			TZ,
			p('view', 'string', 'w,s,e,n: that part of the ways alone'),
			p('tier', 'integer', 'With view: detail tier wanted, log2 of metres')
		],
		answer: {
			runs: 'Per unbroken run lon, lat in 1e-5 degrees, each pair after the first as a step',
			starts: 'Per run the epoch second of its first fix',
			tier: 'Detail tier, log2 of metres'
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/pulse',
		summary: 'Distance per day; with a device also moving time, trips and detail',
		query: [
			TZ,
			p('server', 'string', 'serverId to narrow to'),
			p('device', 'string', 'serverId:deviceId; omitted: every device'),
			ALL_DAYS,
			p('parts', 'string', 'speedBands,cellDiscovery; empty: neither')
		],
		answer: {
			tz: 'Zone used',
			from: 'ISO 8601',
			to: 'ISO 8601',
			days: 'Day labels',
			devices: [
				{
					key: 'serverId:deviceId',
					byDay: [{ day: 'Local day', distanceM: 'Metres', movingS: 'Seconds', trips: 'Count' }]
				}
			],
			detail: 'trips, series, speedBands, cellDiscovery, tail; null without device'
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/pulse/routine',
		summary: 'Routine of one device against its 56 days before the range',
		query: [DEVICE, SERVER, TZ, DAYS],
		answer: {
			routine: 'Score 0..1 and its usual range',
			blocks: 'Score per block of the day',
			hourly: 'Score per day and hour',
			trips: 'Trip counts and lengths against usual',
			thin: 'true: too little history'
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/pulse/places',
		summary: 'Ground new to one device in the range',
		query: [DEVICE, SERVER, TZ, DAYS],
		answer: {
			newCells: 'Cells first visited in the range',
			newPrev: 'Cells first visited in the equally long window before it',
			totalEver: 'Distinct cells ever'
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/passes',
		summary: 'Drives that went past a spot, newest first',
		query: [
			req('lng', 'number', 'Longitude, degrees'),
			LAT,
			FROM,
			TO,
			p('radius_m', 'number', 'Metres, default 15, at most 100'),
			p('limit', 'integer', '1..200, default 50'),
			p('offset', 'integer', 'Default 0'),
			DEVICE_IDS,
			TZ
		],
		answer: {
			total: 'Passes before paging',
			passes: [
				{
					serverId: 'Server',
					deviceId: 'Device id',
					first: 'ISO 8601',
					last: 'ISO 8601',
					kmh: 'Speed at the spot, km/h, or null',
					drive: DRIVE
				}
			]
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/trip-replay/[deviceId]',
		summary:
			'Track of a device in a window for drawing, thinned by zoom; every fix: /api/observations',
		path: [req('deviceId', 'integer', 'Device id')],
		query: [
			SERVER,
			FROM,
			TO,
			p('zoom', 'integer', 'Map zoom the detail is for, default 14'),
			p('bbox', 'string', 'west,south,east,north')
		],
		answer: {
			metadata: { pointCount: 'Points', distanceKm: 'km at full detail, zoom <= 6, else null' },
			positions: [
				{ ts: 'Epoch ms', lat: 'Degrees', lng: 'Degrees', speed: 'km/h', course: 'Degrees' }
			]
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/trip-replay/[deviceId]/extent',
		summary: 'Start and end of the trip around an instant, with its totals',
		path: [req('deviceId', 'integer', 'Device id')],
		query: [
			SERVER,
			req('at', 'string', 'Instant, ISO 8601 with offset'),
			p(
				'gap_s',
				'integer',
				'Silence that ends a trip, seconds, default the setting “Trip interruption” (900)'
			),
			p('quality', 'integer', '0 leaves quality out')
		],
		answer: {
			extent: { from: 'ISO 8601', to: 'ISO 8601', truncated: 'true: the run goes on' },
			stats: {
				distanceKm: 'km',
				durationS: 'Seconds',
				movingS: 'Seconds',
				maxKmh: 'km/h',
				avgKmh: 'km/h'
			},
			quality: 'Gaps and scatter of the fixes'
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/vehicle',
		summary: 'OBD figures of one device, at most 60 days',
		query: [DEVICE, FROM, TO, TZ],
		answer: {
			obd: 'false: the device sends no CAN data',
			unit: '"L" or "%" for fuel',
			days: 'Per local day: voltages, fuel, odometer, temperatures',
			refuels: 'Refuels in the window',
			latest: 'Newest known state'
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/fuposta',
		summary: 'Historical speeds of the cell at a point, at the present hour',
		query: [
			LAT,
			LON,
			p('course', 'number', 'Direction of travel, degrees'),
			p('detail', 'string', '"full": one entry per direction')
		],
		answer: {
			cell: 'H3 index',
			stats: 'mean_speed, p50 and others in km/h (without course)',
			current: 'This cell in the direction (with course)',
			next: 'The next cell (with course)',
			bins: 'Per direction (detail=full)'
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/predict-path',
		summary:
			'Likely way ahead: read off earlier drives through here in this direction, else from the speed statistics',
		query: [
			LAT,
			LON,
			p('course', 'number', 'Degrees; the trail gives the direction first'),
			p('speed', 'number', 'Present speed, km/h'),
			p('horizon', 'number', 'Seconds, default 120, at most 300'),
			p(
				'reach',
				'number',
				'Metres, at most 5000: earlier drives are followed at least this far, past the horizon'
			),
			p('trail', 'string', 'Way so far, "lon,lat" joined by ";", newest first, at most 40 points'),
			p('device', 'string', 'serverId:deviceId of the car, whose own drives count more')
		],
		answer: {
			source: '"driven" (earlier drives) or "statistics"',
			segments: [
				{
					lon: 'Degrees',
					lat: 'Degrees',
					speed_kmh: 'km/h',
					heading: 'Degrees',
					t_s: 'Seconds from now',
					share: 'driven: share of the earlier drives that went on to here, 0..1',
					n: 'statistics: fixes behind the point',
					flow_heading: 'statistics: usual direction here, degrees or null'
				}
			],
			horizon_s: 'Seconds covered',
			requested_horizon_s: 'Seconds asked for, within the limits',
			complete: 'false: the way stops short of the horizon',
			passes: 'driven: drives the answer rests on',
			branches: [
				{
					at: 'driven: index in segments where another way parts',
					share: 'Share of the drives, 0..1',
					segments: 'As segments'
				}
			],
			ends: [
				{
					lon: 'Degrees',
					lat: 'Degrees',
					share: 'driven: share of the drives that stopped there for good, 0..1'
				}
			],
			tiles_loaded: 'statistics: map tiles read'
		}
	},
	{
		method: 'GET',
		route: '/(protected)/api/reachability',
		summary: 'H3 res-10 cells reachable from a point within a time',
		query: [LAT, LON, p('minutes', 'number', '1..60, default 20')],
		answer: { cell_count: 'Cells', cells: [{ h3_index: 'H3 index', minutes: 'Minutes to it' }] }
	},
	{
		method: 'GET',
		route: '/(protected)/api/h3-cells/[z]/[x]/[y]',
		summary: 'Speed statistics of the H3 cells in one map tile',
		path: [
			req('z', 'integer', 'Tile zoom'),
			req('x', 'integer', 'Tile column'),
			req('y', 'integer', 'Tile row')
		],
		query: [
			p('time_bin', 'integer', 'Hour of week 0..167, or of day with collapse=day; default now'),
			p('collapse', 'string', 'none, day or all'),
			p('resolution', 'integer', 'H3 resolution 2..12; default from z'),
			p('speed_floor', 'number', 'km/h, lower end of the band for occ'),
			p('speed_ceil', 'number', 'km/h, upper end of the band for occ'),
			p('accel_thresh', 'number', 'm/s2, default 2.5'),
			p('min_n', 'integer', 'Fewest fixes per cell, default 5')
		],
		answer: [
			{
				h3_index: 'Cell',
				n: 'Fixes',
				mean_speed: 'km/h',
				p10: 'km/h',
				p50: 'km/h',
				p90: 'km/h',
				occ: 'Seconds inside the speed band'
			}
		]
	},
	{
		method: 'GET',
		route: '/(protected)/api/h3-cell-dir',
		summary: 'Speed per direction of one H3 cell',
		query: [req('h3', 'string', 'H3 index, hex'), req('resolution', 'integer', '10 or 12')],
		answer: [
			{
				direction_bin: 'Bin of this cell',
				centre: 'Degrees',
				width: 'Degrees',
				n: 'Fixes',
				t: 'Seconds',
				mean_speed: 'km/h'
			}
		]
	},
	{
		method: 'GET',
		route: '/(protected)/api/heat',
		summary: 'Heatmap line counts of one window of the pixel grid',
		query: [
			{ ...DEVICE_IDS, required: true },
			req('t_start', 'string', 'ISO 8601'),
			req('t_end', 'string', 'ISO 8601'),
			req('zr', 'number', 'Raster zoom of the 512 px world grid, 0..19'),
			req('x0', 'integer', 'Left pixel'),
			req('y0', 'integer', 'Top pixel'),
			req('w', 'integer', 'Width, pixels; w*h at most 4096*4096'),
			req('h', 'integer', 'Height, pixels'),
			req('tier', 'integer', 'Detail tier, log2 of metres (3..15 as installed)'),
			// The drawing's settings, each optional and >= 0 (utils/heatGrid.ts)
			...Object.entries(HEAT_DEFAULTS).map(([k, v]) => p(k, 'number', `Default ${v}`))
		],
		answer: 'Deflated little-endian uint16 counts, row by row',
		media: 'application/octet-stream'
	},
	{
		method: 'GET',
		route: '/(protected)/api/status/[kind]',
		summary: 'State of the data pipeline',
		path: [req('kind', 'string', 'progress, health, workers, tables or pipeline')],
		only: { kind: ['progress', 'health', 'workers', 'tables', 'pipeline'] },
		answer: {
			devices: 'progress: load and prune state per device',
			status: 'health: ok or degraded',
			workers: 'workers: name, alive, age',
			tables: 'tables: rows and newest fix'
		}
	},
	{
		method: 'POST',
		route: '/(protected)/api/route-eta',
		summary: 'Travel time along a road line from historical speeds (computes only)',
		body: [
			{ ...COORDS, description: 'Dense road geometry as [[lon, lat], ...], e.g. from OSRM' },
			p('osrm_duration_s', 'number', 'Router time, fills gaps'),
			p('osrm_distance_m', 'number', 'Router distance, fills gaps')
		],
		answer: {
			eta_s: 'Seconds',
			eta_min_s: 'Seconds',
			eta_max_s: 'Seconds',
			p50_speed_kmh: 'km/h',
			confidence: 'Share of cells with history, 0..1',
			eta_profile: 'Seconds to the end from each point'
		}
	},
	{
		method: 'POST',
		route: '/(protected)/api/route-stats',
		summary: 'Speed distribution or time folds along a line (computes only)',
		body: [
			COORDS,
			p('mode', 'string', '"speed" (default) or "fold"'),
			HOUR,
			p('fold', 'string', '"hour", "day" or "week" (fold mode)'),
			p('tz', 'string', 'IANA zone of a day or week fold'),
			p('accel', 'boolean', 'Add acceleration distributions'),
			p('hour_fallback', 'boolean', 'Use the hour only where the cell supports it')
		],
		answer: {
			edges: 'Speeds in km/h the cdf is taken at',
			cells_total: 'Cells on the line',
			cells_matched: 'Cells with data',
			positions: [{ cum_km: 'km from the start', n: 'Fixes', t: 'Seconds', cdf: 'Share' }]
		}
	},
	{
		method: 'POST',
		route: '/(protected)/api/route-cells',
		summary: 'The H3 cells along a line with their keys for cell-stats (computes only)',
		body: [COORDS],
		answer: {
			cells_total: 'Cells',
			positions: [{ pos: 'Order', cum_km: 'km', key: 'cell:dbin_a:dbin_b' }]
		}
	},
	{
		method: 'POST',
		route: '/(protected)/api/cell-stats',
		summary: 'Speed distributions of the cells named (computes only)',
		body: [req('keys', 'array', 'Keys from route-cells'), HOUR],
		answer: {
			edges: 'Speeds in km/h the cdf is taken at',
			stats: 'Per key: n, t and cdf; keys without enough data are absent'
		}
	}
];

/** Whether an access key may make this request. Anything not listed: no. */
export function keyMayCall(
	method: string,
	routeId: string | null,
	params: Partial<Record<string, string>>
): boolean {
	return ENDPOINTS.some(
		(e) =>
			e.method === method &&
			e.route === routeId &&
			Object.entries(e.only ?? {}).every(([k, values]) => values.includes(params[k] ?? ''))
	);
}
