/**
 * When a rule fires. Pure: the fixes of one device go in oldest first, events come out,
 * and everything that has to survive a restart is in the two state objects.
 * The decisions behind the numbers: docs/design/messages.md.
 */
import { standsSince } from '$lib/server/storage/parked';
import { TRIP_GAP_S } from '$lib/server/storage/pulse';
import { MIN_TRIP_EXTENT_M, STOP_S } from '$lib/shared/trips';
import { placeAt, type NamedPlace } from '$lib/utils/places';
import { haversineM } from '$lib/utils/pulseRoutine';
import type { RuleKind } from '$lib/utils/messages';

/** A silence this long after a fix at rest is a stop: a sleeping tracker sends nothing. */
export const QUIET_STOP_MS = TRIP_GAP_S * 1000;
/** Trail entries closer than this to the one before add nothing to "since when". */
const TRAIL_STEP_M = 20;
const TRAIL_MAX = 300;
/** A battery has to recover this far above the threshold before it can fire again. */
export const BATTERY_REARM = 5;

export interface Fix {
	/** Epoch ms of the fix itself. */
	t: number;
	lat: number;
	lon: number;
	speedKmh: number | null;
	accuracy: number | null;
	/** Percent. */
	battery: number | null;
}

export interface Spot {
	t: number;
	lat: number;
	lon: number;
	speedKmh: number | null;
	accuracy: number | null;
}

export interface DeviceState {
	/** The latest stretch within a trip's length of the newest fix: [t, lat, lon]. */
	trail: [number, number, number][];
	last: Spot | null;
	/** When the device last set off from a stop: the start of the drive under way. */
	movedFrom: number | null;
}

export const newDeviceState = (): DeviceState => ({ trail: [], last: null, movedFrom: null });

export interface RuleState {
	/** A place rule: the device has rested in the place and not left it since. */
	inside?: boolean;
	/** Where it rested. */
	rest?: [number, number];
	/** The first fix seen outside, waiting for a second one. */
	out?: number | null;
	/** A battery rule: the level has been at or above the threshold since it last fired. */
	armed?: boolean;
}

export interface Rule {
	id: number;
	kind: RuleKind;
	place: NamedPlace | null;
	/** The owner's places: which one a point is in depends on all of them. */
	places: readonly NamedPlace[];
	percent: number | null;
	/** null until the rule has been placed against the device's present. */
	state: RuleState | null;
}

export interface Event {
	ruleId: number;
	kind: RuleKind;
	/** Epoch ms of what happened, not of when it was noticed. */
	at: number;
	lat: number;
	lon: number;
	/** The drive that ended or began, for the link. */
	drive: [number, number] | null;
}

/** A coarse fix cannot tell whether the device moved. */
const tells = (f: { accuracy: number | null }) =>
	f.accuracy === null || f.accuracy <= MIN_TRIP_EXTENT_M;

const lastFix = (s: Spot) => ({
	ts: s.t,
	lat: s.lat,
	lon: s.lon,
	speedKmh: s.speedKmh,
	courseDeg: null,
	altitudeM: null,
	accuracyM: s.accuracy
});

/** The arrival the parked rule sees at the newest fix, as of `now`; null when not standing. */
export function standing(dev: DeviceState, now: number): number | null {
	if (!dev.last || !dev.trail.length) return null;
	const since = dev.trail[0][0];
	return standsSince(since, lastFix(dev.last), now) ? since : null;
}

const holds = (r: Rule, at: Spot) =>
	r.place !== null &&
	(at.accuracy === null || at.accuracy <= r.place.radiusM) &&
	placeAt(r.places, at.lat, at.lon)?.id === r.place.id;

/** The device rests at `at` since `since`: every rule whose place holds the spot is inside. */
function rest(dev: DeviceState, rules: Rule[], at: Spot, since: number, out: Event[]): void {
	for (const r of rules) {
		if (!r.state || r.state.inside || !holds(r, at)) continue;
		r.state = { inside: true, rest: [at.lat, at.lon], out: null };
		if (r.kind === 'arrives')
			out.push({
				ruleId: r.id,
				kind: r.kind,
				at: since,
				lat: at.lat,
				lon: at.lon,
				drive: dev.movedFrom !== null && dev.movedFrom < since ? [dev.movedFrom, since] : null
			});
	}
}

/**
 * The device has been quiet since its newest fix: asked by the clock, and again by the
 * fix that ends the quiet. Only the reading "it stands" follows from it.
 */
export function quiet(dev: DeviceState, rules: Rule[], now: number, out: Event[]): void {
	if (!dev.last || now - dev.last.t < QUIET_STOP_MS) return;
	const since = standing(dev, now);
	if (since !== null) rest(dev, rules, dev.last, since, out);
}

/** Places the rules that have no state yet against where the device is. */
export function placeRules(dev: DeviceState, rules: Rule[]): void {
	for (const r of rules) {
		if (r.state) continue;
		r.state = {};
		if (r.kind !== 'arrives' && r.kind !== 'leaves') continue;
		const at = dev.last;
		const there = at !== null && standing(dev, at.t + QUIET_STOP_MS) !== null && holds(r, at);
		r.state = there ? { inside: true, rest: [at.lat, at.lon], out: null } : { inside: false };
	}
}

function battery(rules: Rule[], f: Fix, out: Event[]): void {
	if (f.battery === null) return;
	for (const r of rules) {
		if (r.kind !== 'battery' || !r.state || r.percent === null) continue;
		if (r.state.armed === undefined) r.state = { armed: f.battery >= r.percent };
		else if (r.state.armed && f.battery < r.percent) {
			r.state = { armed: false };
			out.push({ ruleId: r.id, kind: r.kind, at: f.t, lat: f.lat, lon: f.lon, drive: null });
		} else if (f.battery >= Math.min(100, r.percent + BATTERY_REARM)) r.state = { armed: true };
	}
}

function leave(dev: DeviceState, rules: Rule[], f: Fix, out: Event[]): void {
	for (const r of rules) {
		const s = r.state;
		if (!r.place || !s?.inside || !s.rest) continue;
		// Outside by more than the fix may be wrong, and on its way: GPS wander at the
		// edge of a place is neither.
		const gone =
			haversineM(r.place.lat, r.place.lon, f.lat, f.lon) - r.place.radiusM > (f.accuracy ?? 0) &&
			haversineM(s.rest[0], s.rest[1], f.lat, f.lon) > MIN_TRIP_EXTENT_M;
		if (!gone) s.out = null;
		else if (s.out == null) s.out = f.t;
		else {
			if (r.kind === 'leaves')
				out.push({
					ruleId: r.id,
					kind: r.kind,
					at: s.out,
					lat: f.lat,
					lon: f.lon,
					drive: dev.movedFrom !== null && dev.movedFrom <= s.out ? [dev.movedFrom, f.t] : null
				});
			r.state = { inside: false };
		}
	}
}

/** One fix, later than every one before it. Rules must have been placed. */
export function step(dev: DeviceState, rules: Rule[], f: Fix, out: Event[]): void {
	battery(rules, f, out);
	quiet(dev, rules, f.t, out);
	const prev = dev.last;
	if (tells(f)) {
		if (prev && dev.trail.length) {
			// The parked rule, fix by fix: since the last one farther off than a trip has to go.
			let cut = -1;
			for (let i = dev.trail.length - 1; i >= 0; i--) {
				const [, lat, lon] = dev.trail[i];
				if (haversineM(lat, lon, f.lat, f.lon) > MIN_TRIP_EXTENT_M) {
					cut = i;
					break;
				}
			}
			const gap = f.t - prev.t >= QUIET_STOP_MS;
			if (cut >= 0) {
				if (gap || prev.t - dev.trail[0][0] >= STOP_S * 1000) dev.movedFrom = gap ? f.t : prev.t;
				dev.trail = dev.trail.slice(cut + 1);
			}
		}
		const end = dev.trail[dev.trail.length - 1];
		if (!end || haversineM(end[1], end[2], f.lat, f.lon) > TRAIL_STEP_M) {
			dev.trail.push([f.t, f.lat, f.lon]);
			if (dev.trail.length > TRAIL_MAX) dev.trail.splice(1, 1);
		}
		dev.last = { t: f.t, lat: f.lat, lon: f.lon, speedKmh: f.speedKmh, accuracy: f.accuracy };
	}
	leave(dev, rules, f, out);
	const since = tells(f) ? standing(dev, f.t) : null;
	if (since !== null) rest(dev, rules, dev.last!, since, out);
}

/** A silence has to outlast what the device does by itself by this factor. */
export const USUAL_FACTOR = 1.25;

/**
 * From when a silence counts, for a device whose ordinary longest silence is `usualS`
 * seconds (null = not known yet: never).
 */
export function silentFrom(
	lastReport: number,
	hours: number,
	usualS: number | null
): number | null {
	if (usualS === null) return null;
	return lastReport + Math.max(hours * 3600, usualS * USUAL_FACTOR) * 1000;
}
