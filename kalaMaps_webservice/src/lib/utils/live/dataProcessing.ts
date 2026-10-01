import { LiveData, deviceData } from '$lib/stores/shared';
import { get } from 'svelte/store';
import { scatterplot_data, iconLayer_data, type IconEntry } from '$lib/stores/shared';

// --- Configuration for Trail ---
const MAX_TRAIL_AGE_MS = 1 * 60 * 60 * 1000; // 1 hour in milliseconds
// --- End Configuration ---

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
}

function toTrailPoint(p: { longitude: number; latitude: number; fixTime?: string }): TrailPoint {
	return {
		position: [p.longitude, p.latitude],
		size: 5, // Constant size
		color: [255, 0, 0, 255], // Constant color
		timestamp: p.fixTime // Ensure timestamp is included
	};
}

// Prune cadence: the age filter is O(n) with a Date parse per point — at the
// sizing envelope (200 devices x 10 min x 1 fix/s ~ 120k points) running it on
// every append janks the main thread. Appends are cheap pushes; the prune runs
// at most once per interval.
const PRUNE_INTERVAL_MS = 30_000;
let _lastPrune = 0;

/** Append points to the trail; prune older than MAX_TRAIL_AGE_MS on an interval. */
function appendTrailPoints(newPoints: TrailPoint[]) {
	scatterplot_data.update((currentData) => {
		const combinedData = [...currentData, ...newPoints];
		const now = Date.now();
		if (now - _lastPrune < PRUNE_INTERVAL_MS) return combinedData;
		_lastPrune = now;
		return combinedData.filter((point) => {
			try {
				if (!point?.timestamp) return false;
				const pointTimestamp = new Date(point.timestamp).getTime();
				return !isNaN(pointTimestamp) && now - pointTimestamp <= MAX_TRAIL_AGE_MS;
			} catch (e) {
				console.warn(
					'[dataProcessing] Scatterplot: Error parsing timestamp during filtering, discarding point.',
					point.timestamp,
					e
				);
				return false; // Discard points with bad timestamps
			}
		});
	});
}

/**
 * Seed the trail from /api/live-bridge — the recent window between the
 * pruned/MVT layer and the first live WS frame. Trail ONLY: the marker comes
 * from Traccar's WS keyframe on connect, and writing bridge data into LiveData
 * could clobber a newer live fix with an older bridged one.
 */
// Last fixTime appended per device: with many devices online, every LiveData
// tick used to re-append EVERY device's latest point, moved or not — the trail
// grew by fleet-size per frame. Only changed fixes append now.
const _lastAppended: Record<number, string> = {};

export function seedTrail(
	positions: { deviceId?: number; longitude: number; latitude: number; fixTime?: string }[]
): void {
	if (!positions?.length) return;
	appendTrailPoints(positions.map(toTrailPoint));
	// The seed contains each device's newest fix (time-ordered payload) — record
	// it so the first live tick doesn't re-append the same point.
	for (const p of positions) {
		if (p.deviceId != null && p.fixTime) _lastAppended[p.deviceId] = p.fixTime;
	}
}

function updateScatterplotData() {
	const currentLiveData = get(LiveData);

	if (!currentLiveData.positions || Object.keys(currentLiveData.positions).length === 0) {
		return; // No positions to process
	}

	// Append only devices whose fix actually advanced since the last append.
	const changed = Object.values(currentLiveData.positions).filter(
		(p) => p.fixTime && _lastAppended[p.deviceId] !== p.fixTime
	);
	if (changed.length === 0) return;
	for (const p of changed) _lastAppended[p.deviceId] = p.fixTime!;
	appendTrailPoints(changed.map(toTrailPoint));
}

function extractLatLonPerDevice() {
	const currentLiveData = get(LiveData);
	const currentDeviceData = get(deviceData);

	const processedData: Record<string, IconEntry> = Object.create(null);

	Object.values(currentLiveData.positions || {}).forEach((position) => {
		// Ensure position object and coordinates are valid before proceeding
		if (
			!position ||
			typeof position.longitude !== 'number' ||
			typeof position.latitude !== 'number'
		) {
			console.warn('[dataProcessing] IconLayer: Skipping invalid position object:', position);
			return; // Skip this iteration
		}

		const deviceId = position.deviceId;
		const deviceIdStr = String(deviceId);

		// deviceData is seeded from the map page's visible-device list, so a device
		// hidden there (e.g. disabled + hideDisabledDevices) gets no live marker
		// even if the relay still carries a cached position for it.
		if (!currentDeviceData?.[deviceId]) return;

		const deviceEntry: IconEntry = {
			coordinates: [position.longitude, position.latitude],
			icon: 'marker',
			size: 20,
			color: [0, 128, 0, 255],
			deviceId: deviceId,
			category: currentDeviceData?.[deviceId]?.category ?? 'default',
			name: undefined,
			timestamp: position.fixTime
		};

		if (currentDeviceData?.[deviceId]?.name) {
			deviceEntry.name = currentDeviceData[deviceId].name;
		}

		// Overwrite entry for the deviceId (always use the latest)
		processedData[deviceIdStr] = deviceEntry;
	});

	const processedDataArray = Object.values(processedData);
	iconLayer_data.set(processedDataArray);
}
