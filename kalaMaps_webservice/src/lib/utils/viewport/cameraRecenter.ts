// Recenter: how the camera gets ONTO the target when follow engages or resumes
// after a gesture. Pure math — no map, no stores — so it unit-tests without a
// MapLibre mock, same shape as HeadingSpring.
//
// The one hard requirement is that it converges while the target is MOVING, at any
// playback multiplier. The old recenter was a one-shot 660 ms flyTo aimed at the
// target as of the frame it opened; at 60x the playhead ran ~50 s of path time
// during that flight, so the camera landed where the device had been a kilometre
// ago and then hard-snapped. Hence `step()` takes the LIVE target every frame.

import { easeCubicInOut } from 'd3-ease';
import { haversineKm } from '$lib/utils/routeGeometry';

/** Ease the camera onto the target over this much WALL time. */
const RECENTER_MS = 660;
/** Web-mercator ground resolution at zoom 0, 256 px tiles. */
const EQUATOR_M_PER_PIXEL_Z0 = 156543.03392;

export interface LngLat {
	lng: number;
	lat: number;
}

export interface CameraPose extends LngLat {
	zoom: number;
	/** Map canvas height in CSS pixels. */
	heightPx: number;
}

/** The camera position for one recenter frame. */
export interface RecenterFrame extends LngLat {
	zoom: number;
}

/**
 * Is `target` further than `maxViewports` viewport-heights from the camera?
 *
 * Measured in viewport heights, not metres, so the leash scales with zoom and
 * screen size. Ground distance rather than `map.project()`: a target far off-screen
 * on a pitched map can land behind the camera plane, where project() returns a
 * mirrored, useless point.
 */
export function isOffLeash(camera: CameraPose, target: LngLat, maxViewports: number): boolean {
	const metresPerPixel =
		(EQUATOR_M_PER_PIXEL_Z0 * Math.cos((camera.lat * Math.PI) / 180)) / Math.pow(2, camera.zoom);
	const viewportM = camera.heightPx * metresPerPixel;
	if (!Number.isFinite(viewportM) || viewportM <= 0) return true;

	const distanceM = haversineKm([camera.lng, camera.lat], [target.lng, target.lat]) * 1000;
	return distanceM > maxViewports * viewportM;
}

/**
 * An eased catch-up from where the camera was onto a target that keeps moving.
 *
 * The ease fraction is a function of wall time, but the endpoint is re-read from the
 * live target on every `step()`, so the camera lands exactly on the target at t=1 no
 * matter how fast the target is travelling — it always converges within RECENTER_MS.
 *
 * Lerp, not spring: the camera stays on the segment [start, live target], so it
 * cannot overshoot. A spring's steady-state lag is proportional to target velocity,
 * so at high playback speed it would sit permanently stretched — the low-pass
 * failure mode this whole camera path is built to avoid (a fixed-duration easeTo and
 * a spring-damper were both tried here and removed).
 */
export class CameraRecenter {
	private start: (LngLat & { zoom: number }) | null = null;
	private endZoom = 0;
	private startMs = 0;

	get active(): boolean {
		return this.start !== null;
	}

	/** The zoom the open recenter ends at; undefined when none is open. */
	get targetZoom(): number | undefined {
		return this.start ? this.endZoom : undefined;
	}

	/** Begin easing from `from` onto whatever `step()` is handed, ending at `targetZoom`. */
	open(from: LngLat & { zoom: number }, targetZoom: number, nowMs: number): void {
		this.start = { lng: from.lng, lat: from.lat, zoom: from.zoom };
		this.endZoom = targetZoom;
		this.startMs = nowMs;
	}

	cancel(): void {
		this.start = null;
	}

	/**
	 * One frame toward the LIVE target. Returns null when no recenter is open.
	 * Self-clears on the final frame, so `active` goes false and the caller hands
	 * over to the tight per-frame follow.
	 */
	step(target: LngLat, nowMs: number): RecenterFrame | null {
		const start = this.start;
		if (!start) return null;

		const t = Math.min(1, (nowMs - this.startMs) / RECENTER_MS);
		const e = easeCubicInOut(t);
		if (t >= 1) this.start = null;

		return {
			lng: start.lng + (target.lng - start.lng) * e,
			lat: start.lat + (target.lat - start.lat) * e,
			zoom: start.zoom + (this.endZoom - start.zoom) * e
		};
	}
}
