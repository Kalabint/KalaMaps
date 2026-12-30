import { LiveData, deviceData } from '$lib/stores/shared';
import { goneDevices } from '$lib/stores/devices';
import { get } from 'svelte/store';
import {
	scatterplot_data,
	pendingTrail_data,
	iconLayer_data,
	type IconEntry,
	trailSeconds
} from '$lib/stores/shared';
import { trailAgeMs } from '$lib/shared/liveTrail';
import { KNOTS_TO_KMH } from '$lib/shared/units';
import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';

// Entrypoint for the data processing script.
// Camera follow for the live page is driven by a buffered playback tick in
// /map/+page.svelte (time-delayed interpolation of recent fixes). The VM is
// no longer fed directly from this path.
export function processData() {
	extractLatLonPerDevice();
	updateScatterplotData();
}

interface TrailPoint {
	position: number[];
	size: number;
	color: number[];
	timestamp: string | undefined;
	key?: string;
	t?: number;
}

function toTrailPoint(p: {
	deviceId?: number;
	serverId?: string;
	longitude: number;
	latitude: number;
	fixTime?: string;
}): TrailPoint {
	return {
		key:
			p.deviceId != null && p.serverId
				? deviceRefKey({ serverId: p.serverId, deviceId: p.deviceId })
				: undefined,
		position: [p.longitude, p.latitude],
		size: 5, // Constant size
		color: [255, 0, 0, 255], // Constant color
		timestamp: p.fixTime, // Ensure timestamp is included
		t: p.fixTime ? trailSeconds(Date.parse(p.fixTime)) : undefined
	};
}

// Prune cadence: the age filter is O(n) with a Date parse per point — at the
// sizing envelope (200 devices x 10 min x 1 fix/s ~ 120k points) running it on
// every append janks the main thread. Appends are cheap pushes; the prune runs
// at most once per interval.
const PRUNE_INTERVAL_MS = 30_000;
let _lastPrune = 0;

// Fix times on the trail per device (deviceRefKey), epoch ms. A bridge batch overlaps what the
// socket or an earlier batch already put on the trail; only fixes not in here
// append. Pruned with the trail.
const _onTrail = new Map<string, Set<number>>();

/** Record a device's fix as on the trail; false when it already was. */
function markOnTrail(deviceKey: string, fixTime: string): boolean {
	const t = Date.parse(fixTime);
	let seen = _onTrail.get(deviceKey);
	if (!seen) _onTrail.set(deviceKey, (seen = new Set()));
	if (seen.has(t)) return false;
	seen.add(t);
	return true;
}

// A device counts as moving for this long after a fix at driving speed, so a stop
// at a light does not change the trail's length.
const MOVING_WINDOW_MS = 2 * 60_000;
const MOVING_KNOTS = 5 / KNOTS_TO_KMH;
// Newest fix time at that speed per device (deviceRefKey), epoch ms.
const _lastMoved = new Map<string, number>();

function noteMovement(deviceKey: string, p: { speed?: number; fixTime?: string }) {
	if (!p.fixTime || !((p.speed ?? 0) >= MOVING_KNOTS)) return;
	const t = Date.parse(p.fixTime);
	if (t > (_lastMoved.get(deviceKey) ?? -Infinity)) _lastMoved.set(deviceKey, t);
}

/** The trail's age limit at `now`; forgets the devices that no longer count as moving. */
function trailAge(now: number): number {
	for (const [key, t] of _lastMoved) if (!(now - t <= MOVING_WINDOW_MS)) _lastMoved.delete(key);
	return trailAgeMs(_lastMoved.size);
}

/** False for a missing or unreadable timestamp. */
const isWithin = (timestamp: string | undefined, now: number, age: number) =>
	now - Date.parse(timestamp ?? '') <= age;

// Points wait here and reach scatterplot_data in one write per interval: every
// write copies the whole trail (60 min of every device) and re-renders the layer, so
// writing per fix cost more than a fast feed leaves the main thread.
const TRAIL_FLUSH_MS = 1000;
let _pendingTrail: TrailPoint[] = [];
let _flushTimer: ReturnType<typeof setTimeout> | null = null;

/** Queue points for the trail; the next flush appends them and prunes on its interval. */
function appendTrailPoints(newPoints: TrailPoint[]) {
	// Cut before the queue: the pending layer draws it, and an overlapping batch
	// brings back fixes the prune has dropped.
	const now = Date.now();
	const age = trailAge(now);
	const kept = newPoints.filter((p) => isWithin(p.timestamp, now, age));
	if (!kept.length) return;
	_pendingTrail.push(...kept);
	pendingTrail_data.set([..._pendingTrail]);
	if (_flushTimer === null) _flushTimer = setTimeout(flushTrail, TRAIL_FLUSH_MS);
}

/** One scatterplot_data write for everything queued; prune to the trail's age limit on an interval. */
function flushTrail() {
	_flushTimer = null;
	const newPoints = _pendingTrail;
	_pendingTrail = [];
	if (!newPoints.length) return;
	// Same synchronous step as the scatterplot_data write: no point is drawn by both
	// layers, none is missing from both.
	pendingTrail_data.set([]);
	scatterplot_data.update((currentData) => {
		const combinedData = [...currentData, ...newPoints];
		const now = Date.now();
		if (now - _lastPrune < PRUNE_INTERVAL_MS) return combinedData;
		_lastPrune = now;
		// One limit for both: a fix is forgotten only when its point leaves the trail.
		const age = trailAge(now);
		for (const seen of _onTrail.values())
			for (const t of seen) if (!(now - t <= age)) seen.delete(t);
		return combinedData.filter((point) => isWithin(point.timestamp, now, age));
	});
}

/** Takes these devices' points off the trail and forgets what is known of them. */
export function dropTrail(keys: ReadonlySet<string>): void {
	const stays = (p: { key?: string }) => !p.key || !keys.has(p.key);
	_pendingTrail = _pendingTrail.filter(stays);
	pendingTrail_data.set([..._pendingTrail]);
	scatterplot_data.update((data) => data.filter(stays));
	for (const key of keys) {
		_onTrail.delete(key);
		_lastMoved.delete(key);
		delete _lastAppended[key];
	}
}

/**
 * Seed the trail from an /api/live-bridge batch (liveBackfill.ts): the window
 * on load between the pruned/MVT layer and the first live WS frame, or the fixes
 * sent while the page was away. Trail ONLY: the marker comes from Traccar's WS
 * keyframe on connect, and writing bridge data into LiveData could clobber a
 * newer live fix with an older bridged one. A fix already on the trail is
 * skipped, so a batch can overlap anything appended before it.
 */
// Last socket fixTime handled per device: with many devices online, every
// LiveData tick used to re-append EVERY device's latest point, moved or not;
// the trail grew by fleet-size per frame. Only changed fixes are looked at now.
// Written by the socket path only: whether a fix is on the trail is _onTrail's.
const _lastAppended: Record<string, string> = {};

export function seedTrail(
	positions: {
		deviceId?: number;
		serverId?: string;
		longitude: number;
		latitude: number;
		fixTime?: string;
		speed?: number;
	}[]
): void {
	// Nor what is off the list, as of the socket's fixes (traccar_ws.ts).
	const gone = get(goneDevices);
	positions = positions?.filter(
		(p) =>
			p.deviceId == null ||
			!p.serverId ||
			!gone.has(deviceRefKey({ serverId: p.serverId, deviceId: p.deviceId }))
	);
	if (!positions?.length) return;
	// Before the append: the batch itself decides how much of it is kept.
	for (const p of positions)
		if (p.deviceId != null && p.serverId)
			noteMovement(deviceRefKey({ serverId: p.serverId, deviceId: p.deviceId }), p);
	// A batch can raise the count, so its own flush prunes rather than a later one.
	_lastPrune = 0;
	const fresh = positions.filter(
		(p) =>
			p.deviceId == null ||
			!p.serverId ||
			!p.fixTime ||
			markOnTrail(deviceRefKey({ serverId: p.serverId, deviceId: p.deviceId }), p.fixTime)
	);
	if (fresh.length) appendTrailPoints(fresh.map(toTrailPoint));
}

function updateScatterplotData() {
	const currentLiveData = get(LiveData);

	if (!currentLiveData.positions || Object.keys(currentLiveData.positions).length === 0) {
		return; // No positions to process
	}

	// Look only at devices whose fix changed since the last tick; append those a
	// bridge batch has not already put on the trail.
	const changed = Object.entries(currentLiveData.positions).filter(
		([key, p]) => p.fixTime && _lastAppended[key] !== p.fixTime
	);
	if (changed.length === 0) return;
	for (const [key, p] of changed) {
		_lastAppended[key] = p.fixTime!;
		noteMovement(key, p);
	}
	// Every fix of the update, not the newest alone.
	const fresh = changed
		.flatMap(([key, p]) => (p.fixes ?? [p]).map((fix) => [key, fix] as const))
		.filter(([key, p]) => p.fixTime && markOnTrail(key, p.fixTime));
	if (fresh.length) appendTrailPoints(fresh.map(([key, p]) => ({ ...toTrailPoint(p), key })));
}

function extractLatLonPerDevice() {
	const currentLiveData = get(LiveData);
	const currentDeviceData = get(deviceData);

	const processedData: Record<string, IconEntry> = Object.create(null);

	Object.entries(currentLiveData.positions || {}).forEach(([key, position]) => {
		// Ensure position object and coordinates are valid before proceeding
		if (
			!position ||
			typeof position.longitude !== 'number' ||
			typeof position.latitude !== 'number'
		) {
			console.warn('[dataProcessing] IconLayer: Skipping invalid position object:', position);
			return; // Skip this iteration
		}

		// deviceData is seeded from the map page's visible-device list, so a device
		// hidden there (e.g. disabled + hideDisabledDevices) gets no live marker
		// even if the relay still carries a cached position for it.
		if (!currentDeviceData?.[key]) return;

		const deviceEntry: IconEntry = {
			coordinates: [position.longitude, position.latitude],
			icon: 'marker',
			size: 20,
			color: [0, 128, 0, 255],
			deviceId: position.deviceId,
			serverId: position.serverId ?? parseDeviceRefKey(key)?.serverId ?? '',
			category: 'default',
			name: undefined,
			timestamp: position.fixTime,
			fixes: position.fixes ?? [position]
		};

		if (currentDeviceData?.[key]?.name) {
			deviceEntry.name = currentDeviceData[key].name;
		}

		// Overwrite entry for the device ref (always use the latest)
		processedData[key] = deviceEntry;
	});

	const processedDataArray = Object.values(processedData);
	iconLayer_data.set(processedDataArray);
}
