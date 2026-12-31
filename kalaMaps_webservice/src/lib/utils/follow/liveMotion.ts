// The motion of every live device, one engine each: the markers and the follow camera
// ask the same one, so a follow starts and ends on the sample that is drawn.

import { FollowEngine, type FollowFix } from '$lib/utils/follow/followEngine';
import { KNOTS_TO_KMH } from '$lib/shared/units';

const engines = new Map<string, FollowEngine>();

export function motionOf(key: string): FollowEngine {
	let engine = engines.get(key);
	if (!engine) engines.set(key, (engine = new FollowEngine()));
	return engine;
}

export function dropMotion(key: string): void {
	engines.delete(key);
}

/** The feed was away: every icon waits a moment for the way it missed. */
export function expectMotions(): void {
	for (const engine of engines.values()) engine.expectFill();
}

/** Fixes the feed missed while it was away, to the engine of a device already drawn. */
export function fillMotion(key: string, positions: readonly LiveFix[]): void {
	engines.get(key)?.fill(followFixes(positions));
}

/** A live position as Traccar sends it. */
export interface LiveFix {
	latitude: number;
	longitude: number;
	fixTime?: string;
	course?: number;
	/** Knots. */
	speed?: number;
}

/** The fixes of an update as the engine takes them; those without a time or a place are left out. */
export function followFixes(positions: readonly LiveFix[]): FollowFix[] {
	return positions.flatMap((p) => {
		const ts = Date.parse(p.fixTime ?? '');
		const { latitude: lat, longitude: lng, course, speed } = p;
		// (0, 0) is Traccar's default for "no fix"; a bad one would give a NaN camera.
		if (!Number.isFinite(ts) || !Number.isFinite(lat) || !Number.isFinite(lng) || (!lat && !lng))
			return [];
		return {
			ts,
			lat,
			lng,
			course: Number.isFinite(course) ? course : undefined,
			speed: Number.isFinite(speed) ? speed! * KNOTS_TO_KMH : undefined
		};
	});
}
