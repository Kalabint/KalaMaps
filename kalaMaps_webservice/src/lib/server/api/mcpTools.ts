/**
 * The MCP tools. Each is a thin reading of endpoints that keys may call: it asks
 * them as the caller, and returns a compact answer with units in the field names,
 * device names beside ids and times in ISO 8601 with offset.
 */
import { cellArea, cellToLatLng, latLngToCell } from 'h3-js';
import { logger } from '$lib/logger';
import { parseReviewPeriod } from '$lib/shared/review';
import { groupStays, usualTimes } from '$lib/shared/stays';
import { placeAt, type NamedPlace } from '$lib/utils/places';

/** Asks one endpoint as the caller: GET, or POST when a body is given. */
export type ApiCall = (path: string, body?: unknown) => Promise<{ status: number; data: unknown }>;

type Args = Record<string, unknown>;
type Out = Record<string, unknown>;

/** A failure whose text the model should read. */
class ToolError extends Error {}

const DRIVE_TRACK_POINTS = 200;
const PASSES_MAX = 50;
const DAY_MS = 86_400_000;
const two = (n: number) => String(n).padStart(2, '0');

/* eslint-disable @typescript-eslint/no-explicit-any -- the endpoints' own answers */
async function ask(api: ApiCall, path: string, body?: unknown): Promise<any> {
	const { status, data } = await api(path, body);
	if (status >= 200 && status < 300 && data !== null) return data;
	const d = data as { message?: unknown; error?: unknown } | null;
	const why = d?.message ?? d?.error;
	throw new ToolError(typeof why === 'string' ? why : `KalaMaps answered HTTP ${status}.`);
}

const query = (q: Record<string, string | number>) =>
	new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)])).toString();

// ── Arguments ────────────────────────────────────────────────────────────────

function num(args: Args, name: string, min: number, max: number, dflt?: number): number {
	const v = args[name] ?? dflt;
	if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
		throw new ToolError(`${name} must be a number from ${min} to ${max}.`);
	}
	return v;
}

/** An instant; the offset is required, a time without one could mean several. */
function instant(args: Args, name: string): Date {
	const v = args[name];
	const d =
		typeof v === 'string' && /T.*(Z|[+-]\d\d:?\d\d)$/i.test(v) ? new Date(v) : new Date(NaN);
	if (isNaN(d.getTime())) {
		throw new ToolError(`${name} must be an ISO 8601 time with offset, like 2026-03-01T00:00:00Z.`);
	}
	return d;
}

function range(args: Args, maxMs: number, maxText: string): { from: Date; to: Date } {
	const from = instant(args, 'from');
	const to = instant(args, 'to');
	if (to <= from) throw new ToolError('from must be before to.');
	if (to.getTime() - from.getTime() > maxMs) {
		throw new ToolError(`The range is at most ${maxText}: ask in parts.`);
	}
	return { from, to };
}

function zone(args: Args): string {
	const v = args.time_zone ?? 'UTC';
	try {
		if (typeof v !== 'string') throw new Error();
		new Intl.DateTimeFormat('en-CA', { timeZone: v });
		return v;
	} catch {
		throw new ToolError('time_zone must be an IANA name, like Europe/Zurich.');
	}
}

interface Device {
	ref: string;
	serverId: string;
	id: number;
	name: string;
	disabled: boolean;
	lastFixtime: string | null;
}

async function devices(api: ApiCall): Promise<Device[]> {
	const list = await ask(api, '/api/devices');
	return list.map((d: any) => ({ ...d, ref: `${d.serverId}:${d.id}` }));
}

async function device(api: ApiCall, args: Args): Promise<Device> {
	const found = (await devices(api)).find((d) => d.ref === args.device);
	if (!found) throw new ToolError('No such device for this key. Use a device from list_devices.');
	return found;
}

/** The key owner's own places. */
async function namedPlaces(api: ApiCall): Promise<NamedPlace[]> {
	return (await ask(api, '/api/places')).places;
}

/** The review of the period asked for (/api/review), for the device and zone asked. */
async function reviewOf(api: ApiCall, args: Args) {
	const tz = zone(args);
	if (typeof args.period !== 'string' || !parseReviewPeriod(args.period)) {
		throw new ToolError('period must be YYYY-MM or YYYY.');
	}
	const d = await device(api, args);
	const r = await ask(api, `/api/review?${query({ device: d.ref, period: args.period, tz })}`);
	return { tz, d, r };
}

// ── Answers ──────────────────────────────────────────────────────────────────

/** ISO 8601 in the zone, with its offset, to the second. */
export function isoIn(timeZone: string, t: number | string): string {
	const ms = new Date(t).getTime();
	const part = Object.fromEntries(
		new Intl.DateTimeFormat('en-CA', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit'
		})
			.formatToParts(ms)
			.map((p) => [p.type, p.value])
	);
	const wall = `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}`;
	const offMin = Math.round((Date.parse(`${wall}Z`) - Math.floor(ms / 1000) * 1000) / 60_000);
	const abs = Math.abs(offMin);
	return `${wall}${offMin < 0 ? '-' : '+'}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

const dp = (v: number, places: number) => Number(v.toFixed(places));
/** null and absent stay null: a missing measurement is not 0. */
const maybe = (v: number | null | undefined, places: number) =>
	v === null || v === undefined ? null : dp(v, places);
const km = (m: number) => dp(m / 1000, 2);

/**
 * At most `max` of the points, evenly spread, keeping the first, the last and the
 * fastest, so thinning does not take the top speed away.
 */
export function thin<T extends { speed: number }>(points: T[], max: number): T[] {
	const n = points.length;
	if (n <= max) return points;
	const keep = Array.from({ length: max }, (_, k) => Math.round((k * (n - 1)) / (max - 1)));
	let top = 0;
	for (let i = 1; i < n; i++) if (points[i].speed > points[top].speed) top = i;
	if (!keep.includes(top)) {
		let at = 1;
		for (let k = 2; k < max - 1; k++) {
			if (Math.abs(keep[k] - top) < Math.abs(keep[at] - top)) at = k;
		}
		// A list of two has no inner point to give up.
		if (max > 2) keep[at] = top;
	}
	return keep.map((i) => points[i]);
}

/** Speed (km/h) below which the share q of the distribution lies. */
export function percentile(edges: number[], cdf: number[], q: number): number {
	const i = cdf.findIndex((c) => c >= q);
	if (i < 0) return edges[edges.length - 1];
	if (i === 0) return edges[0];
	return dp(
		edges[i - 1] + ((q - cdf[i - 1]) / (cdf[i] - cdf[i - 1])) * (edges[i] - edges[i - 1]),
		1
	);
}

const M_PER_DEG = 111_320;

/** The point `m` metres from (lat, lon) towards `bearing`, short distances only. */
function step(lat: number, lon: number, bearing: number, m: number): [number, number] {
	const r = (bearing * Math.PI) / 180;
	return [
		lon + (m * Math.sin(r)) / (M_PER_DEG * Math.cos((lat * Math.PI) / 180)),
		lat + (m * Math.cos(r)) / M_PER_DEG
	];
}

/** Half the line usual_speed asks about, metres: a res-12 cell is about 20 m across. */
const PROBE_M = 8;

// ── Tools ────────────────────────────────────────────────────────────────────

interface Tool {
	name: string;
	title: string;
	description: string;
	properties: Record<string, Record<string, unknown>>;
	required: string[];
	run: (api: ApiCall, args: Args) => Promise<Out>;
}

const PERIOD_ARG = { type: 'string', description: '"YYYY-MM" or "YYYY"' };
const DEVICE_ARG = { type: 'string', description: '"serverId:deviceId" from list_devices' };
const ZONE_ARG = {
	type: 'string',
	description: 'IANA time zone of the answer and of local days, default UTC'
};
const TIME_ARG = (what: string) => ({
	type: 'string',
	description: `${what}, ISO 8601 with offset, like 2026-03-01T00:00:00+01:00`
});
const LAT_ARG = { type: 'number', description: 'Latitude, degrees' };
const LON_ARG = { type: 'number', description: 'Longitude, degrees' };

const DEFINITIONS: Tool[] = [
	{
		name: 'list_devices',
		title: 'List devices',
		description:
			'The vehicles and phones this key may read, with names, ids and when each was last heard from (UTC).',
		properties: {},
		required: [],
		run: async (api) => ({
			devices: (await devices(api)).map((d) => ({
				device: d.ref,
				name: d.name,
				disabled: d.disabled,
				last_heard: d.lastFixtime ? isoIn('UTC', d.lastFixtime) : null
			}))
		})
	},
	{
		name: 'last_position',
		title: 'Last position',
		description:
			'The newest stored GPS fix of one device and its age in seconds, with the name of the place it lies in when the key owner has named it. An old fix means the device is silent or parked, not that it is there now for certain.',
		properties: { device: DEVICE_ARG, time_zone: ZONE_ARG },
		required: ['device'],
		run: async (api, args) => {
			const tz = zone(args);
			const d = await device(api, args);
			const { fix } = await ask(api, `/api/devices/${d.id}/last?${query({ server: d.serverId })}`);
			const who = { device: d.ref, name: d.name };
			if (!fix) return { ...who, fix: null };
			const place = placeAt(await namedPlaces(api), fix.lat, fix.lon)?.name;
			return {
				...who,
				fix: {
					time: isoIn(tz, fix.ts),
					age_s: fix.ageS,
					lat: dp(fix.lat, 6),
					lon: dp(fix.lon, 6),
					speed_kmh: maybe(fix.speedKmh, 1),
					course_deg: maybe(fix.courseDeg, 0),
					altitude_m: maybe(fix.altitudeM, 0),
					accuracy_m: maybe(fix.accuracyM, 0),
					...(place && { place })
				}
			};
		}
	},
	{
		name: 'activity',
		title: 'Activity per day',
		description:
			'Distance (km), moving time (seconds) and number of drives per local day, for the last 1 to 31 days ending today. Days without any stored data are listed separately.',
		properties: {
			device: DEVICE_ARG,
			days: { type: 'integer', description: 'Days ending today, 1..31, default 7' },
			time_zone: ZONE_ARG
		},
		required: ['device'],
		run: async (api, args) => {
			const tz = zone(args);
			const days = Math.floor(num(args, 'days', 1, 31, 7));
			const d = await device(api, args);
			const r = await ask(
				api,
				`/api/pulse?${query({ server: d.serverId, device: d.ref, days, tz, parts: '' })}`
			);
			const rows: any[] = r.devices[0]?.byDay ?? [];
			const seen = new Set(rows.map((x) => x.day));
			return {
				device: d.ref,
				name: d.name,
				time_zone: tz,
				days: rows.map((x) => ({
					day: x.day,
					distance_km: km(x.distanceM),
					moving_s: x.movingS,
					drives: x.trips
				})),
				days_without_data: (r.days as string[]).filter((day) => !seen.has(day))
			};
		}
	},
	{
		name: 'drives',
		title: 'Drives',
		description:
			'Drives (trips separated by 15 minutes without movement) of one device starting in a range of at most 31 days, newest first: start, end, distance in km, top speed in km/h, and the names of the places it starts and ends in where the key owner has named them.',
		properties: {
			device: DEVICE_ARG,
			from: TIME_ARG('Earliest start'),
			to: TIME_ARG('Latest start (excluded)'),
			time_zone: ZONE_ARG
		},
		required: ['device', 'from', 'to'],
		run: async (api, args) => {
			const tz = zone(args);
			const { from, to } = range(args, 31 * DAY_MS, '31 days');
			const d = await device(api, args);
			const r = await ask(
				api,
				`/api/drives?${query({ device: d.ref, from: from.toISOString(), to: to.toISOString(), tz })}`
			);
			const places = await namedPlaces(api);
			return {
				device: d.ref,
				name: d.name,
				drives: r.drives.map((x: any) => {
					const from = placeAt(places, x.startLat, x.startLon)?.name;
					const to = placeAt(places, x.endLat, x.endLon)?.name;
					return {
						start: isoIn(tz, x.startedAt),
						end: isoIn(tz, x.endedAt),
						duration_s: Math.round(x.durationS),
						distance_km: km(x.distanceM),
						top_speed_kmh: x.maxKmh,
						...(from && { from_place: from }),
						...(to && { to_place: to }),
						...(x.cut && { cut_off: true })
					};
				})
			};
		}
	},
	{
		name: 'review',
		title: 'A month or a year',
		description:
			'The totals of one device in a month ("2026-12") or a year ("2026"): distance, drives, time at the wheel, days driven, longest drive, furthest from the usual place, new ground and busiest day, with the period before where it is recorded whole. A running period is compared over the same number of days. Answers "how much did I drive in December".',
		properties: {
			device: DEVICE_ARG,
			period: PERIOD_ARG,
			time_zone: ZONE_ARG
		},
		required: ['device', 'period'],
		run: async (api, args) => {
			const { tz, d, r } = await reviewOf(api, args);
			const figures = (f: any) => ({
				distance_km: km(f.distanceM),
				drives: f.drives,
				driving_s: f.drivingS,
				days_driven: f.daysDriven,
				longest_drive: f.longest && {
					start: isoIn(tz, f.longest.startedAt),
					distance_km: km(f.longest.distanceM)
				},
				farthest_from_usual_place_km: f.farthestM === null ? null : km(f.farthestM),
				new_cells: f.newCells,
				busiest_day: f.busiest && {
					day: f.busiest.day,
					distance_km: km(f.busiest.distanceM),
					drives: f.busiest.drives
				}
			});
			return {
				device: d.ref,
				name: d.name,
				time_zone: tz,
				period: r.period,
				still_running: r.running,
				first_day_on_record: r.since,
				...figures(r.figures),
				before: r.before && {
					period: r.before.period,
					days_compared: r.before.days,
					...figures(r.before)
				}
			};
		}
	},
	{
		name: 'time_at_places',
		title: 'Time at places',
		description:
			'How long and how often one device stood in each place in a month ("2026-12") or a year ("2026"), most time first: seconds, stays, days, the average stay and the usual times of arriving and leaving on weekdays and weekends. Places carry the names the key owner gave them; other spots have their position, rare ones are summed as other stops. A stay is the time between two drives, so stops under 15 minutes are none. Answers "how many days was I at work in December, from when to when" and "how long does the car stand at home".',
		properties: {
			device: DEVICE_ARG,
			period: PERIOD_ARG,
			time_zone: ZONE_ARG
		},
		required: ['device', 'period'],
		run: async (api, args) => {
			const { tz, d, r } = await reviewOf(api, args);
			const period = { from: r.from, to: r.to, tz };
			const clock = (m: number | null) =>
				m === null ? null : `${two(Math.floor(m / 60))}:${two(m % 60)}`;
			return {
				device: d.ref,
				name: d.name,
				time_zone: tz,
				period: r.period,
				still_running: r.running,
				first_day_on_record: r.since,
				places: groupStays(r.stays, await namedPlaces(api), period).map((row) => {
					const usual = usualTimes(row.stays, period);
					const times = (t: (typeof usual)['weekday']) =>
						t.arrive === null && t.leave === null
							? null
							: { arrives: clock(t.arrive), leaves: clock(t.leave) };
					const now = row.stays.find((s) => s.running);
					const unknown = row.stays.length - row.count;
					return {
						...(row.kind === 'other'
							? { other_stops: true }
							: {
									name: row.place?.name ?? null,
									lat: dp(row.at[1], 5),
									lon: dp(row.at[0], 5)
								}),
						total_s: row.totalS,
						stays: row.count,
						days: row.days,
						average_stay_s: row.avgS,
						...(row.kind !== 'other' && {
							usual_weekdays: times(usual.weekday),
							usual_weekends: times(usual.weekend)
						}),
						...(now && {
							there_since: isoIn(tz, now.arrived!),
							// Still there only as far as the device was heard from.
							last_position_there: isoIn(tz, now.until ?? now.arrived!)
						}),
						// Arrived or left without a record: in no total or average.
						...(unknown && { stays_with_an_end_unknown: unknown })
					};
				})
			};
		}
	},
	{
		name: 'drive_track',
		title: 'Track of a drive',
		description: `The path of one device between two times (at most 24 h), thinned to at most ${DRIVE_TRACK_POINTS} points: time, position, speed in km/h. Take from and to from the drives tool.`,
		properties: {
			device: DEVICE_ARG,
			from: TIME_ARG('Start'),
			to: TIME_ARG('End'),
			max_points: {
				type: 'integer',
				description: `2..${DRIVE_TRACK_POINTS}, default ${DRIVE_TRACK_POINTS}`
			},
			time_zone: ZONE_ARG
		},
		required: ['device', 'from', 'to'],
		run: async (api, args) => {
			const tz = zone(args);
			const { from, to } = range(args, DAY_MS, '24 hours');
			const max = Math.floor(num(args, 'max_points', 2, DRIVE_TRACK_POINTS, DRIVE_TRACK_POINTS));
			const d = await device(api, args);
			const r = await ask(
				api,
				`/api/trip-replay/${d.id}?${query({ server: d.serverId, from: from.toISOString(), to: to.toISOString(), zoom: 14 })}`
			);
			const points = thin(r.positions as any[], max);
			return {
				device: d.ref,
				name: d.name,
				points_before_thinning: r.positions.length,
				points: points.map((x: any) => ({
					time: isoIn(tz, x.ts),
					lat: dp(x.lat, 5),
					lon: dp(x.lng, 5),
					speed_kmh: dp(x.speed, 0)
				}))
			};
		}
	},
	{
		name: 'passes',
		title: 'Drives past a place',
		description:
			'Which drives went within radius_m of a place between two times, newest first, with the time and speed at the place. Covers every device of this key unless one is named.',
		properties: {
			lat: LAT_ARG,
			lon: LON_ARG,
			from: TIME_ARG('Start of the search'),
			to: TIME_ARG('End of the search'),
			radius_m: { type: 'number', description: 'Metres, 1..100, default 15' },
			limit: { type: 'integer', description: `1..${PASSES_MAX}, default 20` },
			device: DEVICE_ARG,
			time_zone: ZONE_ARG
		},
		required: ['lat', 'lon', 'from', 'to'],
		run: async (api, args) => {
			const tz = zone(args);
			const { from, to } = range(args, Infinity, '');
			const q: Record<string, string | number> = {
				lat: num(args, 'lat', -85, 85),
				lng: num(args, 'lon', -180, 180),
				radius_m: num(args, 'radius_m', 1, 100, 15),
				limit: Math.floor(num(args, 'limit', 1, PASSES_MAX, 20)),
				from: from.toISOString(),
				to: to.toISOString(),
				tz
			};
			if (args.device !== undefined) q.device_ids = (await device(api, args)).ref;
			const names = new Map((await devices(api)).map((d) => [d.ref, d.name]));
			const r = await ask(api, `/api/passes?${query(q)}`);
			return {
				total: r.total,
				passes: r.passes.map((x: any) => {
					const ref = `${x.serverId}:${x.deviceId}`;
					return {
						device: ref,
						name: names.get(ref) ?? null,
						time: isoIn(tz, x.first),
						speed_kmh: maybe(x.kmh, 0),
						drive: x.drive && {
							start: isoIn(tz, x.drive.startedAt),
							end: isoIn(tz, x.drive.endedAt),
							distance_km: km(x.drive.distanceM)
						}
					};
				})
			};
		}
	},
	{
		name: 'usual_speed',
		title: 'Usual speed at a place',
		description:
			'The historical speed (km/h: 15th, 50th, 85th percentile) at one place in one direction of travel, over all devices that take part in statistics. The place must lie on the road to within a few metres. For both directions call twice, 180 degrees apart. The hour is in UTC.',
		properties: {
			lat: LAT_ARG,
			lon: LON_ARG,
			heading_deg: {
				type: 'number',
				description: 'Direction of travel, degrees clockwise from north, 0..360'
			},
			hour_utc: { type: 'integer', description: 'Hour of day in UTC, 0..23; omit for all hours' }
		},
		required: ['lat', 'lon', 'heading_deg'],
		run: async (api, args) => {
			const lat = num(args, 'lat', -85, 85);
			const lon = num(args, 'lon', -180, 180);
			const heading = num(args, 'heading_deg', 0, 360);
			const hour =
				args.hour_utc === undefined ? undefined : Math.floor(num(args, 'hour_utc', 0, 23));
			const r = await ask(api, '/api/route-stats', {
				coords: [step(lat, lon, heading, -PROBE_M), step(lat, lon, heading, PROBE_M)],
				mode: 'speed',
				...(hour !== undefined && { hour, hour_fallback: true })
			});
			// The cell at the place: the middle of the probe line.
			const mid = PROBE_M / 1000;
			const [at] = [...r.positions].sort(
				(a: any, b: any) => Math.abs(a.cum_km - mid) - Math.abs(b.cum_km - mid)
			);
			if (!at) return { found: false, note: 'Too little data here in this direction.' };
			return {
				found: true,
				speed_kmh: {
					p15: percentile(r.edges, at.cdf, 0.15),
					p50: percentile(r.edges, at.cdf, 0.5),
					p85: percentile(r.edges, at.cdf, 0.85)
				},
				samples: at.n,
				only_this_hour: at.hour === true,
				from_neighbouring_cells: at.pooled === true
			};
		}
	},
	{
		name: 'travel_time_area',
		title: 'Area reachable in a time',
		description:
			'How far one can get from a place within so many minutes, from historical speeds: the reachable area in km2 and the farthest point reached in each of 8 directions. Only places with recorded history count, so the area is a lower bound.',
		properties: {
			lat: LAT_ARG,
			lon: LON_ARG,
			minutes: { type: 'number', description: '1..60, default 20' }
		},
		required: ['lat', 'lon'],
		run: async (api, args) => {
			const lat = num(args, 'lat', -85, 85);
			const lon = num(args, 'lon', -180, 180);
			const minutes = num(args, 'minutes', 1, 60, 20);
			const r = await ask(api, `/api/reachability?${query({ lat, lon, minutes })}`);
			return { minutes, ...areaSummary(lat, lon, r.cells) };
		}
	}
];

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

function areaSummary(lat: number, lon: number, cells: { h3_index: string; minutes: number }[]) {
	const far: Record<string, { km: number; lat: number; lon: number; minutes: number }> = {};
	// The start cell is always listed: alone, nothing was reached.
	const start = latLngToCell(lat, lon, 10);
	let area = 0;
	let reached = 0;
	for (const c of cells) {
		area += cellArea(c.h3_index, 'km2');
		if (c.h3_index === start) continue;
		reached++;
		const [clat, clon] = cellToLatLng(c.h3_index);
		const north = (clat - lat) * M_PER_DEG;
		const east = (clon - lon) * M_PER_DEG * Math.cos((lat * Math.PI) / 180);
		const dist = dp(Math.hypot(north, east) / 1000, 2);
		const bearing = (Math.atan2(east, north) * 180) / Math.PI;
		const dir = COMPASS[Math.round((bearing + 360) / 45) % 8];
		if (!far[dir] || dist > far[dir].km) {
			far[dir] = { km: dist, lat: dp(clat, 5), lon: dp(clon, 5), minutes: c.minutes };
		}
	}
	return reached === 0
		? { area_km2: null, note: 'No recorded history to travel along from here.' }
		: { area_km2: dp(area, 2), farthest: far };
}

/** tools/list: every tool reads only. */
export const TOOLS = DEFINITIONS.map((t) => ({
	name: t.name,
	title: t.title,
	description: t.description,
	inputSchema: {
		type: 'object',
		properties: t.properties,
		required: t.required,
		additionalProperties: false
	},
	annotations: { readOnlyHint: true, openWorldHint: false }
}));

/** tools/call for a listed name: a failure is a result the model can read (isError). */
export async function callTool(name: string, args: Args, api: ApiCall): Promise<Out> {
	const tool = DEFINITIONS.find((t) => t.name === name)!;
	try {
		const unknown = Object.keys(args).find((k) => !Object.hasOwn(tool.properties, k));
		if (unknown) throw new ToolError(`${name} has no argument "${unknown}".`);
		const out = await tool.run(api, args);
		return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
	} catch (e) {
		if (!(e instanceof ToolError)) {
			logger.error(`MCP tool ${name} failed`, {
				error: e instanceof Error ? e.message : String(e)
			});
		}
		const text = e instanceof ToolError ? e.message : 'The tool failed on the server.';
		return { content: [{ type: 'text', text }], isError: true };
	}
}
