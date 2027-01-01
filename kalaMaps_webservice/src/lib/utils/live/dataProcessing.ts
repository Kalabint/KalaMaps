import { LiveData, deviceData } from '$lib/stores/shared';
import { goneDevices } from '$lib/stores/devices';
import { get } from 'svelte/store';
import { liveTrails, iconLayer_data, type IconEntry, type TrailFix } from '$lib/stores/shared';
import { trailAgeMs } from '$lib/shared/liveTrail';
import { KNOTS_TO_KMH } from '$lib/shared/units';
import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
import { mergeByTime } from '$lib/utils/flybyCorridor';

// Entrypoint for the data processing script.
// Camera follow for the live page is driven by a buffered playback tick in
// /map/+page.svelte (time-delayed interpolation of recent fixes). The VM is
// no longer fed directly from this path.
export function processData() {
	extractLatLonPerDevice();
	updateTrails();
}

type RawFix = { longitude: number; latitude: number; fixTime?: string; speed?: number };

const toFix = (p: RawFix): TrailFix => ({
	lon: p.longitude,
	lat: p.latitude,
	kmh: (p.speed ?? NaN) * KNOTS_TO_KMH,
	t: Date.parse(p.fixTime ?? '')
});

// A trail is cut at its old end in pieces, a sixth of the age limit apart: chevrons are
// counted from where a line starts, so every cut moves them along it.
const CUTS_PER_AGE = 6;
let _lastPrune = 0;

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

/**
 * Puts each device's fixes on its trail, in their places by time, and cuts all trails to the
 * age limit when a cut is due. A fix is kept by its age alone: one dated in the future stays,
 * one without a readable time is dropped.
 */
function addToTrails(more: ReadonlyMap<string, TrailFix[]>): void {
	const now = Date.now();
	const age = trailAge(now);
	const kept = (f: TrailFix) => now - f.t <= age;
	const next = { ...get(liveTrails) };
	let changed = false;
	for (const [key, fixes] of more) {
		const held = next[key] ?? [];
		const merged = mergeByTime(held, fixes.filter(kept));
		if (merged.length === held.length) continue;
		next[key] = merged;
		changed = true;
	}
	if (now - _lastPrune >= age / CUTS_PER_AGE) {
		_lastPrune = now;
		for (const [key, fixes] of Object.entries(next)) {
			const from = fixes.findIndex(kept);
			if (from === 0) continue;
			if (from < 0) delete next[key];
			else next[key] = fixes.slice(from);
			changed = true;
		}
	}
	if (changed) liveTrails.set(next);
}

/** Takes these devices' trails away and forgets what is known of them. */
export function dropTrail(keys: ReadonlySet<string>): void {
	liveTrails.update((trails) =>
		Object.fromEntries(Object.entries(trails).filter(([key]) => !keys.has(key)))
	);
	for (const key of keys) {
		_lastMoved.delete(key);
		delete _lastAppended[key];
	}
}

// Last socket fixTime handled per device: with many devices online, every LiveData tick
// would otherwise merge every device's latest fix again, moved or not.
const _lastAppended: Record<string, string> = {};

/**
 * Seed the trail from an /api/live-bridge batch (liveBackfill.ts): the window
 * on load between the pruned/MVT layer and the first live WS frame, or the fixes
 * sent while the page was away. Trail ONLY: the marker comes from Traccar's WS
 * keyframe on connect, and writing bridge data into LiveData could clobber a
 * newer live fix with an older bridged one. A batch can overlap what is held.
 */
export function seedTrail(positions: (RawFix & { deviceId?: number; serverId?: string })[]): void {
	// Nor what is off the list, as of the socket's fixes (traccar_ws.ts).
	const gone = get(goneDevices);
	const more = new Map<string, TrailFix[]>();
	for (const p of positions ?? []) {
		if (p.deviceId == null || !p.serverId) continue;
		const key = deviceRefKey({ serverId: p.serverId, deviceId: p.deviceId });
		if (gone.has(key)) continue;
		// Before the merge: the batch itself decides how much of it is kept.
		noteMovement(key, p);
		const mine = more.get(key);
		if (mine) mine.push(toFix(p));
		else more.set(key, [toFix(p)]);
	}
	if (!more.size) return;
	// A batch can raise the count, so it is cut to the age limit at once.
	_lastPrune = 0;
	addToTrails(more);
}

function updateTrails() {
	// Look only at devices whose fix changed since the last tick.
	const changed = Object.entries(get(LiveData).positions || {}).filter(
		([key, p]) => p.fixTime && _lastAppended[key] !== p.fixTime
	);
	if (changed.length === 0) return;
	for (const [key, p] of changed) {
		_lastAppended[key] = p.fixTime!;
		noteMovement(key, p);
	}
	// Every fix of the update, not the newest alone.
	addToTrails(new Map(changed.map(([key, p]) => [key, (p.fixes ?? [p]).map(toFix)])));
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
