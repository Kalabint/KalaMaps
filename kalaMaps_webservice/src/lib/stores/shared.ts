import { writable } from 'svelte/store';

// --- Traccar WebSocket data shapes ---
// Known fields are typed; open-ended Traccar attributes live under `attributes`.

export interface TraccarDevice {
	id: number;
	/** Upstream server the relay tagged the frame with (live entries only). */
	serverId?: string;
	positionId?: number;
	name?: string;
	/** Traccar's device category (car, person, ...): the live marker's icon. */
	category?: string | null;
	/** online | offline | unknown — pushed whenever Traccar flips a connection. */
	status?: string;
	lastUpdate?: string | null;
	attributes?: Record<string, unknown>;
}

export interface TraccarPosition {
	id: number;
	deviceId: number;
	/** Upstream server the relay tagged the frame with (live entries only). */
	serverId?: string;
	longitude: number;
	latitude: number;
	fixTime?: string;
	speed?: number;
	course?: number;
	/** metres */
	altitude?: number;
	/** metres */
	accuracy?: number;
	address?: string | null;
	valid?: boolean;
	attributes?: Record<string, unknown>;
	/** The last known place, read from the database: no live fix. */
	stored?: boolean;
	/** Where the update that brought this one held several of the device: all of them,
	 *  oldest first, this one last. */
	fixes?: TraccarPosition[];
}

export interface TraccarEvent {
	id: number;
	attributes?: Record<string, unknown>;
}

// --- Live Data Stores ---

// Holds raw data from WebSocket. devices/positions are keyed by deviceRefKey
// ("serverId:deviceId"): a device id is unique only within one server.
export const LiveData = writable<{
	devices: Record<string, TraccarDevice>;
	positions: Record<string, TraccarPosition>;
	events: TraccarEvent[];
}>({ devices: {}, positions: {}, events: [] });

// Holds supplementary device data (e.g., from initial API load), keyed by deviceRefKey
export const deviceData = writable<Record<string, TraccarDevice>>({});

/** Counts the relay's hints that the device list has changed (live/deviceList.ts). */
export const deviceListHint = writable(0);

// Flag for WebSocket connection status
export const websocket_connection_lost = writable<boolean>(false);

// deviceRefKey ("serverId:deviceId") of the device to follow, or null
export const followDevice = writable<string | null>(null);

/** Where the followed vehicle is drawn in this frame: the point the camera is aimed at,
 *  behind the newest fix. Written by the ViewportManager's follow loop; null while no
 *  live follow runs. */
export interface FollowPoint {
	/** followDevice of a session it drives; null for a page's own (the shared page). */
	key: string | null;
	lat: number;
	lng: number;
	/** See followEngine's FollowStep. */
	ts: number;
	passedTs: number;
	ahead: { ts: number; lat: number; lng: number; speed?: number }[];
}
export const followPoint = writable<FollowPoint | null>(null);

// --- Deck.gl Layer Data Stores ---

// Data formatted for ScatterplotLayer (produced by live/dataProcessing.ts)
export interface ScatterEntry {
	position: number[];
	size: number;
	color: number[];
	timestamp: string | undefined;
	/** deviceRefKey, so a gone device's points can leave. */
	key?: string;
	/** The fix time as trailSeconds, for the trail to end at the followed vehicle. */
	t?: number;
}
const TRAIL_EPOCH_MS = Date.now();
/** Fix time as the trail's GPU filter takes it: small enough for its 32-bit floats. */
export const trailSeconds = (ms: number): number => (ms - TRAIL_EPOCH_MS) / 1000;
export const scatterplot_data = writable<ScatterEntry[]>([]);
// Trail points queued but not yet flushed into scatterplot_data (about one second of
// points): drawn by their own small layer so the trail still advances per fix.
export const pendingTrail_data = writable<ScatterEntry[]>([]);

// Data formatted for IconLayer (produced by live/dataProcessing.ts)
export interface IconEntry {
	coordinates: number[];
	icon: string;
	size: number;
	color: number[];
	deviceId: number;
	serverId: string;
	category: string;
	name: string | undefined;
	timestamp: string | undefined;
}
export const iconLayer_data = writable<IconEntry[]>([]);

/** Traccar's category per deviceRefKey, read with each /api/live-bridge answer; the socket's device updates carry it too. */
export const deviceCategories = writable<Record<string, string>>({});

// Deck.gl PathLayer config bags for the active route (built in osrm_router.js)
export const routeLayerData = writable<Record<string, unknown>[]>([]);

// Points for the OSRM route query ([lon, lat] pairs, set on map click)
export const routePoints = writable<[number, number][]>([]);

// Per-route ETA info (index matches routeLayerData)
export const routeInfo = writable<
	{
		duration: number; // OSRM duration in seconds
		distance: number; // OSRM distance in metres
		coords: number[][]; // full route geometry [lon, lat, z]
		speed_kmh: number[]; // OSRM speed per segment, coords[i] -> coords[i + 1]
		eta_s: number | null | undefined;
		eta_min_s: number | null;
		eta_max_s: number | null;
		p50_speed_kmh: number | null;
		confidence: number | null;
		eta_profile: number[] | null; // seconds remaining at each coord index (from fuposta)
	}[]
>([]);

// Last used start/end for re-routing on profile/alternatives change
export const routeEndpoints = writable<{ start: [number, number]; end: [number, number] } | null>(
	null
);

// Wall-clock timestamp (Date.now()) when the current route was activated
export const routeActivatedAt = writable<number | null>(null);

// Message from the last failed route request; null while a route is in hand.
// Set alongside the routeInfo/routeLayerData reset, so it is non-null exactly
// when the planner cleared the route rather than drawing one.
export const routingError = writable<string | null>(null);

/** One hop of a predicted way. `share`: of the earlier drives, how many went on over it (0 to 1). */
export interface PathHop {
	path: number[][];
	speed_kmh: number;
	share?: number;
}

// Future path prediction segments from /api/predict-path: the most likely way
export const futurePathData = writable<PathHop[]>([]);

/** What else that answer says: driven before or worked out from the statistics, and the other ways. */
export interface PathForecast {
	source: 'driven' | 'statistics';
	branches: PathHop[][];
}
export const futurePathForecast = writable<PathForecast | null>(null);

/** One /api/live-bridge fix. */
export interface BridgeFix {
	deviceId: number;
	serverId: string;
	longitude: number;
	latitude: number;
	fixTime: string;
	/** knots, as Traccar sends it */
	speed?: number;
}

/**
 * /api/live-bridge's latest answer as one batch (liveBackfill.ts): the window on
 * load, then the fixes sent while the page was away, every visible device's.
 * `seq` counts batches, so a consumer feeds each one once; 0 = none yet.
 */
export const liveBridge = writable<{ seq: number; positions: BridgeFix[] }>({
	seq: 0,
	positions: []
});
