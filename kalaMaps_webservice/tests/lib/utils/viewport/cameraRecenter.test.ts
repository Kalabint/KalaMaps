import { describe, it, expect } from 'vitest';
import { CameraRecenter, isOffLeash, type LngLat } from '$lib/utils/viewport/cameraRecenter';
import { haversineKm } from '$lib/utils/routeGeometry';

const HEIGHT_PX = 900;
const ZOOM = 15;
const START: LngLat = { lng: 13.4, lat: 52.52 }; // Berlin

/** Metres per degree of longitude at the test latitude — for building targets. */
const M_PER_DEG_LNG = haversineKm([13.4, 52.52], [13.5, 52.52]) * 10 * 1000; // km/0.1deg -> m/deg

/** A target driving due east at `kmh`, sampled at path time `pathMs`. */
const targetAt = (kmh: number, pathMs: number): LngLat => ({
	lng: START.lng + ((kmh / 3.6) * (pathMs / 1000)) / M_PER_DEG_LNG,
	lat: START.lat
});

const metresBetween = (a: LngLat, b: LngLat) => haversineKm([a.lng, a.lat], [b.lng, b.lat]) * 1000;

/**
 * Run a recenter opened `openGapM` behind a target moving at `kmh` under a playback
 * multiplier, stepping in 16 ms wall frames. Returns the camera/target gap over time.
 */
function simulate(kmh: number, speedMult: number, openGapM: number, wallMs = 2000) {
	const r = new CameraRecenter();

	// Camera starts `openGapM` west of where the target is at path time 0.
	const camStart = {
		lng: START.lng - openGapM / M_PER_DEG_LNG,
		lat: START.lat,
		zoom: ZOOM
	};
	r.open(camStart, ZOOM, 0);

	const gaps: number[] = [];
	let camera: LngLat = camStart;
	for (let wall = 0; wall <= wallMs; wall += 16) {
		const target = targetAt(kmh, wall * speedMult); // playhead runs at speedMult x wall time
		const frame = r.step(target, wall);
		camera = frame ? { lng: frame.lng, lat: frame.lat } : target; // closed -> tight follow
		gaps.push(metresBetween(camera, target));
	}
	return { gaps, active: r.active };
}

describe('CameraRecenter', () => {
	it('converges onto a target moving at 1x', () => {
		const { gaps, active } = simulate(100, 1, 400);
		expect(active).toBe(false);
		expect(gaps.at(-1)!).toBeLessThan(0.01);
	});

	// The regression this whole change exists for. The old recenter was a one-shot
	// flyTo aimed at the target as of the frame it opened, so at 60x the target had
	// moved ~1.4 km by the time it landed and the camera hard-snapped to catch up.
	it('converges onto a target moving at 60x, and gets there in the same wall time as 1x', () => {
		const { gaps, active } = simulate(100, 60, 400);
		expect(active).toBe(false);
		expect(gaps.at(-1)!).toBeLessThan(0.01);

		// Closed by RECENTER_MS (660 ms) of wall time — a frame at 700 ms is already
		// in tight follow, i.e. the multiplier does not stretch the catch-up.
		const frameAt700ms = Math.floor(700 / 16);
		expect(gaps[frameAt700ms]).toBeLessThan(0.01);
	});

	it('never overshoots the target (a spring would)', () => {
		// The camera must stay on the segment [start, live target] — it approaches from
		// the west and must never end up east of the target.
		const r = new CameraRecenter();
		const camStart = { lng: START.lng - 400 / M_PER_DEG_LNG, lat: START.lat, zoom: ZOOM };
		r.open(camStart, ZOOM, 0);

		for (let wall = 0; wall <= 660; wall += 16) {
			const target = targetAt(100, wall * 60);
			const frame = r.step(target, wall);
			if (!frame) break;
			expect(frame.lng).toBeLessThanOrEqual(target.lng + 1e-9);
			expect(frame.lng).toBeGreaterThanOrEqual(camStart.lng - 1e-9);
		}
	});

	it('eases the zoom to the committed zoom, not past it', () => {
		const r = new CameraRecenter();
		r.open({ ...START, zoom: 11 }, 16, 0);
		const mid = r.step(START, 330)!;
		expect(mid.zoom).toBeGreaterThan(11);
		expect(mid.zoom).toBeLessThan(16);
		const end = r.step(START, 660)!;
		expect(end.zoom).toBeCloseTo(16, 6);
		expect(r.active).toBe(false);
	});

	it('step() returns null when no recenter is open', () => {
		expect(new CameraRecenter().step(START, 0)).toBeNull();
		const r = new CameraRecenter();
		r.open({ ...START, zoom: ZOOM }, ZOOM, 0);
		r.cancel();
		expect(r.step(START, 100)).toBeNull();
	});
});

describe('isOffLeash', () => {
	const camera = { ...START, zoom: ZOOM, heightPx: HEIGHT_PX };
	// One viewport height at z15, lat 52.5, 900 px ≈ 2.6 km.
	const viewportM = HEIGHT_PX * ((156543.03392 * Math.cos((52.52 * Math.PI) / 180)) / 2 ** ZOOM);

	it('keeps a target inside the leash', () => {
		const near = { lng: START.lng + (viewportM * 0.5) / M_PER_DEG_LNG, lat: START.lat };
		expect(isOffLeash(camera, near, 1.5)).toBe(false);
	});

	it('flags a target beyond the leash', () => {
		const far = { lng: START.lng + (viewportM * 2) / M_PER_DEG_LNG, lat: START.lat };
		expect(isOffLeash(camera, far, 1.5)).toBe(true);
	});

	it('scales with zoom: the same gap is off-leash zoomed in, on-leash zoomed out', () => {
		const gapM = viewportM * 2;
		const target = { lng: START.lng + gapM / M_PER_DEG_LNG, lat: START.lat };
		expect(isOffLeash(camera, target, 1.5)).toBe(true);
		expect(isOffLeash({ ...camera, zoom: ZOOM - 3 }, target, 1.5)).toBe(false);
	});
});
