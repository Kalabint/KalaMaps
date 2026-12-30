/**
 * A month, a year or the whole record of one device (/api/review). Drives and driving time are
 * Pulse's (keptTrips.ts), so the figures are those of the Drives list and of
 * Pulse. New ground comes from km_device_hour_cells, as on Pulse's "Explored";
 * the track comes from a coarse tier. Stays are the time between the drives
 * (shared/stays.ts). None of it is held in memory.
 */
import { kmQueryLong } from './kalamapsDb';
import { TRIP_GAP_S, isoDate, zonedMidnight } from './pulse';
import { dayIn, queryDrivesAndQuarters, queryTripRows, type TripRow } from './keptTrips';
import { droveOn } from '$lib/shared/trips';
import {
	daysBetween,
	periodBounds,
	parseReviewPeriod,
	periodKey,
	shiftPeriod,
	weekday,
	type ReviewData,
	type ReviewDrive,
	type ReviewFigures,
	type ReviewPeriod,
	type ReviewTrack
} from '$lib/shared/review';
import { spotsOf, staysOf } from '$lib/shared/stays';

/** Read this far past both ends of a window, so a drive over the edge comes whole (drives.ts). */
const PAD_MS = 6 * 3_600_000;
export interface Trip extends ReviewDrive {
	day: string;
	ends: [[number, number], [number, number]];
}

/** Drive rows as Review's, each with its day in the zone. */
const tripsOf = (day: (t: number) => string, rows: TripRow[]): Trip[] =>
	rows.map((r) => ({
		day: day(r.started_at),
		startedAt: Math.round(r.started_at),
		endedAt: Math.round(r.ended_at),
		distanceM: Math.round(r.distance_m),
		ends: [
			[r.start_lon, r.start_lat],
			[r.end_lon, r.end_lat]
		]
	}));

/**
 * From [local day, local hour] to seconds moving, and the days with data, of a
 * device's quarter hours. A day whose one row is booked on the row before it
 * shows by the quarter's last fix.
 */
function hoursOf(tz: string, day: (t: number) => string, quarters: number[]) {
	const clock = new Intl.DateTimeFormat('en-GB', {
		timeZone: tz,
		hour: '2-digit',
		hourCycle: 'h23'
	});
	const present = new Set<string>();
	const moving = new Map<string, { day: string; hour: number; us: number }>();
	for (let i = 0; i < quarters.length; i += 4) {
		const [t, , us, lastFix] = quarters.slice(i, i + 4);
		const label = day(t);
		const hour = Number(clock.format(t));
		present.add(label).add(day(lastFix));
		const h = moving.get(`${label} ${hour}`) ?? { day: label, hour, us: 0 };
		h.us += us;
		moving.set(`${label} ${hour}`, h);
	}
	return { present, moving: [...moving.values()] };
}

// ── Figures ──────────────────────────────────────────────────────────────────

/** Where the drives start and end most often; null without drives. */
export function usualPlace(trips: readonly Trip[]): [number, number] | null {
	const spots = spotsOf(
		trips.flatMap((t) => t.ends),
		(end) => end
	);
	return spots.sort((a, b) => b.items.length - a.items.length)[0]?.at ?? null;
}

const driveOf = ({ startedAt, endedAt, distanceM }: Trip): ReviewDrive => ({
	startedAt,
	endedAt,
	distanceM
});

/** The figures of the drives that started before `cut`, and their days. */
export function summarise(all: readonly Trip[], cut: number) {
	const trips = all.filter((t) => t.startedAt < cut);
	const byDay = new Map<string, { distanceM: number; drives: number; first: ReviewDrive }>();
	let longest: ReviewDrive | null = null;
	let distanceM = 0;
	let drivingS = 0;
	for (const t of trips) {
		distanceM += t.distanceM;
		drivingS += Math.round((t.endedAt - t.startedAt) / 1000);
		if (!longest || t.distanceM > longest.distanceM) longest = driveOf(t);
		const d = byDay.get(t.day);
		if (!d) byDay.set(t.day, { distanceM: t.distanceM, drives: 1, first: driveOf(t) });
		else {
			d.distanceM += t.distanceM;
			d.drives++;
			if (t.startedAt < d.first.startedAt) d.first = driveOf(t);
		}
	}
	let busiest: ReviewFigures['busiest'] = null;
	for (const [day, d] of byDay)
		if (!busiest || d.distanceM > busiest.distanceM) busiest = { day, ...d };
	return {
		figures: {
			distanceM,
			drives: trips.length,
			drivingS,
			daysDriven: byDay.size,
			longest,
			busiest
		},
		byDay
	};
}

// ── Other reads ──────────────────────────────────────────────────────────────

const NOT_NULL_ISLAND = 'NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)';

/**
 * Tier `tier` and coarser, named one by one. Asked as `d_log2 >= N`, a read in time order
 * takes a tile's GiST index, which looks cheap and reads every device of the period.
 * Named, the btree (server_id, deviceid, d_log2, fixtime) seeks the period in each tier.
 * Inlined: a partial index matches literals only.
 */
const tiersFrom = (tier: number): string =>
	`d_log2 = ANY('{${Array.from({ length: 31 - tier }, (_, i) => tier + i)}}')`;

export async function firstFix(serverId: string, deviceId: number): Promise<Date | null> {
	const r = await kmQueryLong<{ t: number }>(
		`SELECT (extract(epoch FROM fixtime) * 1000)::float8 AS t FROM km_pruned
		 WHERE server_id = $1 AND deviceid = $2 ORDER BY fixtime LIMIT 1`,
		[serverId, deviceId]
	);
	return r.rows.length ? new Date(Number(r.rows[0].t)) : null;
}

/**
 * The newest position, not the last contact: km_devices.last_fixtime can be years
 * later than any position and says nothing about where the device was.
 */
export async function lastFix(serverId: string, deviceId: number): Promise<Date | null> {
	const r = await kmQueryLong<{ newest: number | null }>(
		`SELECT (extract(epoch FROM max(fixtime)) * 1000)::float8 AS newest FROM (
			(SELECT fixtime FROM km_positions
			  WHERE server_id = $1 AND deviceid = $2 AND is_spike IS NOT TRUE
			    AND NOT (lat = 0 AND lon = 0)
			  ORDER BY fixtime DESC LIMIT 1)
			UNION ALL
			(SELECT fixtime FROM km_pruned
			  WHERE server_id = $1 AND deviceid = $2 AND ${NOT_NULL_ISLAND}
			  ORDER BY fixtime DESC LIMIT 1)
		) f`,
		[serverId, deviceId]
	);
	const t = r.rows[0]?.newest;
	return t === null || t === undefined ? null : new Date(Number(t));
}

/** 512 m: the far end of a way, at a quarter of the rows of the lines' tier. */
const FAR_TIER = 9;

async function farthest(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	place: [number, number] | null
): Promise<number | null> {
	if (!place) return null;
	const r = await kmQueryLong<{ m: number | null }>(
		`SELECT max(ST_DistanceSphere(geom, ST_SetSRID(ST_MakePoint($5, $6), 4326)))::float8 AS m
		 FROM km_pruned
		 WHERE server_id = $1 AND deviceid = $2 AND d_log2 >= ${FAR_TIER}
		   AND fixtime >= $3 AND fixtime < $4 AND ${NOT_NULL_ISLAND}`,
		[serverId, deviceId, from.toISOString(), to.toISOString(), place[0], place[1]]
	);
	const m = r.rows[0]?.m;
	return m === null || m === undefined ? null : Math.round(m);
}

/**
 * Cells first logged in [from, to) and in [prevFrom, prevTo); null for a device
 * whose cells are not collected. The rollup's hours are UTC.
 */
async function newCells(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	prevFrom: Date,
	prevTo: Date
): Promise<[number, number] | null> {
	const r = await kmQueryLong<{ cur: number; prev: number; ever: number }>(
		`WITH first_seen AS (
			SELECT c, min(day + make_interval(hours => hod)) AS t
			FROM km_device_hour_cells h
			JOIN km_devices d ON d.server_id = h.server_id AND d.device_id = h.deviceid AND d.h3_enabled,
			     unnest(h.cells) AS c
			WHERE h.server_id = $1 AND h.deviceid = $2 AND h.day <= $4::timestamp::date
			GROUP BY c
		)
		SELECT count(*) FILTER (WHERE t >= $3::timestamp AND t < $4::timestamp)::int AS cur,
		       count(*) FILTER (WHERE t >= $5::timestamp AND t < $6::timestamp)::int AS prev,
		       count(*)::int AS ever
		FROM first_seen`,
		[serverId, deviceId, ...[from, to, prevFrom, prevTo].map((d) => d.toISOString())]
	);
	const row = r.rows[0];
	return row?.ever ? [Number(row.cur), Number(row.prev)] : null;
}

/** The wall clock of `now` in the zone, as ms after its local midnight. */
function intoDay(tz: string, now: Date): number {
	return now.getTime() - zonedMidnight(tz, isoDate(tz, now))!.getTime();
}

/** The first instant of the month `step` months from that of the local day `day`. */
const monthStart = (tz: string, day: string, step: number): Date =>
	zonedMidnight(tz, periodBounds(shiftPeriod(parseReviewPeriod(day.slice(0, 7))!, step)).first)!;

/**
 * The nearest drive that starts before `t` (step -1) or from `t` on (1), in
 * windows that double until the records end.
 */
async function driveBeyond(
	day: (t: number) => string,
	serverId: string,
	deviceId: number,
	t: number,
	step: -1 | 1,
	since: number,
	now: number
): Promise<Trip | undefined> {
	for (let span = 31 * 86_400_000; step < 0 ? t > since : t <= now; t += step * span, span *= 2) {
		const [a, b] = step < 0 ? [t - span, t] : [t, t + span];
		const rows = await queryTripRows(
			serverId,
			deviceId,
			new Date(a - PAD_MS),
			new Date(b + PAD_MS)
		);
		const found = rows.filter((r) => r.started_at >= a && r.started_at < b);
		if (found.length) return tripsOf(day, found).at(step < 0 ? -1 : 0);
	}
}

export async function queryReview(
	tz: string,
	serverId: string,
	deviceId: number,
	period: ReviewPeriod,
	now: Date = new Date()
): Promise<ReviewData> {
	const whole = period.kind === 'all';
	const today = isoDate(tz, now);
	const [since, seen] = await Promise.all([
		firstFix(serverId, deviceId),
		lastFix(serverId, deviceId)
	]);
	const sinceDay = since ? isoDate(tz, since) : null;
	// The whole record runs from the first fix to today.
	const { first, next } = periodBounds(period, {
		first: sinceDay && sinceDay < today ? sinceDay : today,
		last: today
	});
	const from = zonedMidnight(tz, first)!;
	const end = zonedMidnight(tz, next)!;
	const running = first <= today && today < next;

	const all = daysBetween(first, next);
	const days = all.filter((d) => d <= today);
	// The whole record has no period before: it is its own, and covered by nothing.
	const prevPeriod = shiftPeriod(period, -1);
	const prev = whole ? { first, next } : periodBounds(prevPeriod);
	const prevFrom = zonedMidnight(tz, prev.first)!;
	const prevDays = daysBetween(prev.first, prev.next);
	// A running period is set against as many days of the one before, up to the
	// same time of day; a period still to come against nothing.
	const fits = !running || days.length <= prevDays.length;
	const covered = !!since && sinceDay! < prev.first && days.length > 0 && fits;
	const prevCut = running
		? zonedMidnight(tz, prevDays[days.length - 1] ?? prev.first)!.getTime() + intoDay(tz, now)
		: from.getTime();

	// The stays at both edges need the drives on either side of the period: the
	// period before or its last month, and the month after.
	const lead = covered ? prevFrom : whole ? from : monthStart(tz, first, -1);
	const tail = whole ? end : monthStart(tz, next, 1);
	const read =
		since && tail > since && lead <= now
			? await queryDrivesAndQuarters(
					serverId,
					deviceId,
					new Date(lead.getTime() - PAD_MS),
					new Date(tail.getTime() + PAD_MS),
					from.getTime() - PAD_MS,
					end.getTime() + PAD_MS
				)
			: { trips: [], quarters: [] };
	const day = dayIn(tz);
	const trips = tripsOf(day, read.trips).filter(
		(t) => t.startedAt >= lead.getTime() && t.startedAt < tail.getTime()
	);
	const own = trips.filter((t) => t.startedAt >= from.getTime() && t.startedAt < end.getTime());
	let drivePrior = trips.findLast((t) => t.startedAt < from.getTime());
	let driveAfter = trips.find((t) => t.startedAt >= end.getTime());
	if (since && since < end && from <= now) {
		const beyond = (t: Date, step: -1 | 1) =>
			driveBeyond(day, serverId, deviceId, t.getTime(), step, since.getTime(), now.getTime());
		[drivePrior, driveAfter] = await Promise.all([
			drivePrior ?? beyond(lead, -1),
			driveAfter ?? beyond(tail, 1)
		]);
	}

	const usual = usualPlace(own);
	const cut = Math.min(end.getTime(), now.getTime());
	const [far, prevFar, cells] = await Promise.all([
		farthest(serverId, deviceId, from, end, usual),
		covered ? farthest(serverId, deviceId, prevFrom, new Date(prevCut), usual) : null,
		// Over the whole record every cell is new.
		since && days.length && !whole
			? newCells(serverId, deviceId, from, new Date(cut), prevFrom, new Date(prevCut))
			: null
	]);

	const cur = summarise(own, end.getTime());
	const { present, moving } = hoursOf(tz, day, read.quarters);
	const hours = {
		weekday: { days: 0, s: new Array<number>(24).fill(0) },
		weekend: { days: 0, s: new Array<number>(24).fill(0) }
	};
	const kind = (day: string) => (weekday(day) < 5 ? hours.weekday : hours.weekend);
	const inPeriod = (day: string) => day >= first && day < next;
	// Only days on record count: a day before the first fix is not a day without driving.
	for (const d of days) if (sinceDay && d >= sinceDay) kind(d).days++;
	for (const { day, hour, us } of moving)
		if (inPeriod(day)) kind(day).s[hour] += Math.round(us / 1e6);

	let was: ReviewData['before'] = null;
	if (covered) {
		const s = summarise(
			trips.filter((t) => t.startedAt >= prevFrom.getTime() && t.startedAt < from.getTime()),
			prevCut
		);
		was = {
			...s.figures,
			farthestM: prevFar,
			newCells: cells && sinceDay! < prev.first ? cells[1] : null,
			period: periodKey(prevPeriod),
			days: running ? days.length : prevDays.length
		};
	}

	const stays = staysOf(
		[...(drivePrior ? [drivePrior] : []), ...own, ...(driveAfter ? [driveAfter] : [])],
		{
			from: from.getTime(),
			end: end.getTime(),
			now: now.getTime(),
			seen: seen?.getTime() ?? null
		},
		TRIP_GAP_S * 1000
	);

	return {
		period: periodKey(period),
		tz,
		from: first,
		to: all[all.length - 1],
		today,
		running,
		since: sinceDay,
		figures: {
			...cur.figures,
			farthestM: far,
			// Records that begin inside the period leave nothing to be new against.
			newCells: cells && since! < from ? cells[0] : null
		},
		before: was,
		days: [...present]
			.filter(inPeriod)
			.sort()
			.map((day) => [day, cur.byDay.get(day)?.distanceM ?? 0, cur.byDay.get(day)?.first ?? null]),
		hours,
		usualPlace: usual,
		stays
	};
}

// ── Track ────────────────────────────────────────────────────────────────────

/** Points a track may have before the next coarser tier is taken. */
export const TRACK_MAX = 60_000;
/** The finest tier asked for: 128 m for a month, 256 m for a year, 1 km for all. */
const TRACK_TIER = { month: 7, year: 8, all: 10 } as const;
const COARSEST_TIER = 12;
/** The finest tier of a part in view: 64 m, the finest with an index by device. */
const VIEW_TIER = 6;

/** The part of the ways a zoomed map asks for again, finer. */
export interface TrackPart {
	/** West, south, east, north. */
	view: [number, number, number, number];
	tier: number;
}
/** Fixes (epoch s, lon, lat) as delta-coded runs, broken between drives. */
export function encodeTrack(
	rows: readonly { t: number; lon: number; lat: number }[],
	/** Longest step, in degrees of either axis; a longer one breaks the run. */
	step = Infinity
): Pick<ReviewTrack, 'runs' | 'starts'> {
	const runs: number[][] = [];
	const starts: number[] = [];
	let run: number[] = [];
	let start = 0;
	// Too short a run draws nothing and is left out with its start.
	const end = () => {
		if (run.length <= 2) return;
		runs.push(run);
		starts.push(start);
	};
	let prev: { t: number; lon: number; lat: number } | null = null;
	let px = 0;
	let py = 0;
	for (const r of rows) {
		const broken =
			!prev ||
			!droveOn(r.t - prev.t) ||
			Math.abs(r.lon - prev.lon) > step ||
			Math.abs(r.lat - prev.lat) > step;
		const x = Math.round(r.lon * 1e5);
		const y = Math.round(r.lat * 1e5);
		if (broken) {
			end();
			run = [x, y];
			start = Math.round(r.t);
		} else if (x !== px || y !== py) run.push(x - px, y - py);
		px = x;
		py = y;
		prev = r;
	}
	end();
	return { runs, starts };
}

export async function queryReviewTrack(
	tz: string,
	serverId: string,
	deviceId: number,
	period: ReviewPeriod,
	now: Date = new Date(),
	part?: TrackPart
): Promise<ReviewTrack> {
	// Of the whole record the track starts wherever the fixes do.
	const { first, next } = periodBounds(period, { first: '2000-01-01', last: isoDate(tz, now) });
	const from = zonedMidnight(tz, first)!;
	const to = zonedMidnight(tz, next)!;
	const own = TRACK_TIER[period.kind];
	// A way that leaves the part and comes back must not be drawn across it: such a
	// step is longer than the room the caller left around what it shows.
	const step = part && Math.min(part.view[2] - part.view[0], part.view[3] - part.view[1]) / 4;
	for (let tier: number = part ? Math.max(VIEW_TIER, Math.min(part.tier, own)) : own; ; tier++) {
		// One row over the cap says the tier is too fine.
		const r = await kmQueryLong<{ t: number; lon: number; lat: number }>(
			`SELECT extract(epoch FROM fixtime)::float8 AS t, ST_X(geom) AS lon, ST_Y(geom) AS lat
			 FROM km_pruned
			 WHERE server_id = $1 AND deviceid = $2 AND ${tiersFrom(tier)}
			   AND fixtime >= $3 AND fixtime < $4 AND ${NOT_NULL_ISLAND}
			   ${part ? 'AND geom && ST_MakeEnvelope($5, $6, $7, $8, 4326)' : ''}
			 ORDER BY fixtime
			 LIMIT ${TRACK_MAX + 1}`,
			[serverId, deviceId, from.toISOString(), to.toISOString(), ...(part?.view ?? [])]
		);
		if (r.rows.length <= TRACK_MAX || tier === COARSEST_TIER)
			return { ...encodeTrack(r.rows.slice(0, TRACK_MAX), step), tier };
	}
}
