/**
 * A month or a year of one device (/api/review). Drives are Pulse's
 * (PULSE_TRIPS_SQL), so the figures are those of the Drives list; nothing
 * aggregates them, so a period is read month by month from km_pruned and a
 * closed month is kept in memory. New ground comes from km_device_hour_cells,
 * as on Pulse's "Explored"; the track comes from a coarse tier. Stays are the
 * time between the drives of those months (shared/stays.ts).
 */
import { kmQueryLong } from './kalamapsDb';
import {
	MOVING_KMH,
	PULSE_JIT_ABOVE_COST,
	PULSE_TRIPS_SQL,
	SEQ_CTE,
	SPEED_ACC_M,
	TRIP_GAP_S,
	isoDate,
	zonedMidnight
} from './pulse';
import { FINAL_AFTER_MS, historyChecked, onHistoryChange, touches } from '../cache/historyChanges';
import { MIN_TRIP_EXTENT_M } from '$lib/shared/trips';
import { deviceRefKey } from '$lib/deviceRef';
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
import { staysOf } from '$lib/shared/stays';

/** Read this far past both ends of a month, so a drive over the edge comes whole (drives.ts). */
const PAD_MS = 6 * 3_600_000;
/**
 * Months one review reads at once, the period before included; each takes two
 * connections, so a review holds at most 6 of the pool's.
 */
const PARALLEL = 3;
/** A closed month is read again after this, for what no job reports (an import). */
const KEEP_MS = 60 * 60_000;
const KEEP_MAX = 240;

export interface Trip extends ReviewDrive {
	day: string;
	ends: [[number, number], [number, number]];
}

export interface MonthDigest {
	trips: Trip[];
	/** [local day, local hour, seconds moving]; a row with 0 marks a day with data. */
	hours: [string, number, number][];
}

/** A month's moving seconds per local day and hour. */
export const REVIEW_HOURS_SQL = `
	${SEQ_CTE}
	SELECT to_char(day, 'YYYY-MM-DD') AS day,
	       extract(hour FROM ((fixtime AT TIME ZONE 'UTC') AT TIME ZONE $1))::int AS hour,
	       COALESCE(sum(extract(epoch FROM fixtime - prev_ft))
	         FILTER (WHERE fixtime - prev_ft < make_interval(secs => $6) AND kmh >= $7), 0)::float8 AS s
	FROM seq
	GROUP BY 1, 2`;

async function readMonth(
	tz: string,
	serverId: string,
	deviceId: number,
	first: string,
	next: string
): Promise<MonthDigest> {
	const from = zonedMidnight(tz, first)!;
	const to = zonedMidnight(tz, next)!;
	const window = [
		tz,
		serverId,
		[deviceId],
		new Date(from.getTime() - PAD_MS).toISOString(),
		new Date(to.getTime() + PAD_MS).toISOString(),
		TRIP_GAP_S
	];
	const [trips, hours] = await Promise.all([
		kmQueryLong<Record<string, number | string>>(
			PULSE_TRIPS_SQL,
			[...window, MIN_TRIP_EXTENT_M, SPEED_ACC_M],
			{ jitAboveCost: PULSE_JIT_ABOVE_COST }
		),
		kmQueryLong<{ day: string; hour: number; s: number }>(
			REVIEW_HOURS_SQL,
			[...window, MOVING_KMH],
			{ jitAboveCost: PULSE_JIT_ABOVE_COST }
		)
	]);
	return {
		trips: trips.rows
			.map((r) => ({
				day: String(r.day),
				startedAt: Math.round(Number(r.started_at)),
				endedAt: Math.round(Number(r.ended_at)),
				distanceM: Math.round(Number(r.distance_m)),
				ends: [
					[Number(r.start_lon), Number(r.start_lat)],
					[Number(r.end_lon), Number(r.end_lat)]
				] as Trip['ends']
			}))
			.filter((t) => t.startedAt >= from.getTime() && t.startedAt < to.getTime()),
		hours: hours.rows
			.map((r): [string, number, number] => [String(r.day), Number(r.hour), Number(r.s)])
			.filter(([day]) => day >= first && day < next)
	};
}

// ── Kept months and tracks ───────────────────────────────────────────────────

interface Kept {
	value: Promise<unknown>;
	at: number;
	device: string;
	from: number;
	to: number;
}
const kept = new Map<string, Kept>();
/** Reads of history that is still open, shared while they run. */
const reading = new Map<string, Promise<unknown>>();

onHistoryChange((changes) => {
	for (const [k, e] of kept)
		if (changes.some((c) => touches(c, [e.device], e.from, e.to, e.at))) kept.delete(k);
});

/**
 * `make`'s value, kept while [from, to] is closed history that nothing has
 * rewritten. An open one is only shared by those who ask while it is read.
 * `drawnFrom` names the history a value turned out to rest on beyond that range;
 * null: on history still open, so it is not kept.
 */
async function keep<T>(
	key: string,
	device: string,
	from: number,
	to: number,
	make: () => Promise<T>,
	drawnFrom?: (value: T) => [number, number] | null
): Promise<T> {
	if (to + FINAL_AFTER_MS > Date.now()) {
		let value = reading.get(key) as Promise<T> | undefined;
		if (!value) {
			value = make().finally(() => reading.delete(key));
			reading.set(key, value);
		}
		return value;
	}
	await historyChecked();
	const hit = kept.get(key);
	if (hit && Date.now() - hit.at < KEEP_MS) return hit.value as Promise<T>;
	const value = make();
	const entry = { value, at: Date.now(), device, from, to };
	kept.delete(key);
	kept.set(key, entry);
	value.then(
		(v) => {
			if (!drawnFrom || kept.get(key) !== entry) return;
			const span = drawnFrom(v);
			if (!span || span[1] + FINAL_AFTER_MS > Date.now()) kept.delete(key);
			else {
				entry.from = Math.min(entry.from, span[0]);
				entry.to = Math.max(entry.to, span[1]);
			}
		},
		() => kept.delete(key)
	);
	for (const k of kept.keys()) {
		if (kept.size <= KEEP_MAX) break;
		kept.delete(k);
	}
	return value;
}

/** For tests. */
export const forgetReviews = () => {
	kept.clear();
	reading.clear();
};

/**
 * For each period, its months that lie between the first record and now, read and
 * joined. The months of all periods are one queue, PARALLEL of them at a time.
 */
async function readPeriods(
	tz: string,
	serverId: string,
	deviceId: number,
	periods: ReviewPeriod[],
	since: Date,
	now: Date
): Promise<MonthDigest[]> {
	const device = deviceRefKey({ serverId, deviceId });
	const wanted = periods.flatMap((period, of) => {
		const months =
			period.kind === 'month'
				? [period]
				: Array.from(
						{ length: 12 },
						(_, i): ReviewPeriod => ({ kind: 'month', year: period.year, month: i + 1 })
					);
		return months.flatMap((m) => {
			const { first, next } = periodBounds(m);
			const from = zonedMidnight(tz, first)!.getTime();
			const to = zonedMidnight(tz, next)!.getTime();
			return to > since.getTime() && from <= now.getTime() ? [{ of, first, next, from, to }] : [];
		});
	});
	const digests: MonthDigest[] = [];
	let taken = 0;
	const reader = async () => {
		while (taken < wanted.length) {
			const i = taken++;
			const m = wanted[i];
			digests[i] = await keep(
				`m|${device}|${tz}|${m.first}`,
				device,
				m.from - PAD_MS,
				m.to + PAD_MS,
				() => readMonth(tz, serverId, deviceId, m.first, m.next)
			);
		}
	};
	await Promise.all(Array.from({ length: PARALLEL }, reader));
	return periods.map((_, of) => {
		const own = digests.filter((_d, i) => wanted[i].of === of);
		return { trips: own.flatMap((d) => d.trips), hours: own.flatMap((d) => d.hours) };
	});
}

// ── Figures ──────────────────────────────────────────────────────────────────

const PLACE_M = 300;
/** A place with this share of all starts and ends is one of the frequent ones. */
const PLACE_SHARE = 0.2;

function metres(a: [number, number], b: [number, number]): number {
	const x = (b[0] - a[0]) * 111_320 * Math.cos((a[1] * Math.PI) / 180);
	return Math.hypot(x, (b[1] - a[1]) * 110_540);
}

/**
 * Where the drives start and end most often: ends within PLACE_M of each other
 * are one place. The first is the usual place; the others hold PLACE_SHARE.
 */
export function frequentPlaces(trips: readonly Trip[]): [number, number][] {
	const places: { at: [number, number]; n: number }[] = [];
	for (const end of trips.flatMap((t) => t.ends)) {
		const near = places.find((p) => metres(p.at, end) <= PLACE_M);
		if (!near) places.push({ at: [...end], n: 1 });
		else {
			near.n++;
			near.at = [
				near.at[0] + (end[0] - near.at[0]) / near.n,
				near.at[1] + (end[1] - near.at[1]) / near.n
			];
		}
	}
	places.sort((a, b) => b.n - a.n);
	return places.filter((p, i) => i === 0 || p.n >= PLACE_SHARE * trips.length * 2).map((p) => p.at);
}

const driveOf = ({ startedAt, endedAt, distanceM }: Trip): ReviewDrive => ({
	startedAt,
	endedAt,
	distanceM
});

/** The figures of the drives that started before `cut`, and their days. */
export function summarise(digest: MonthDigest, cut: number) {
	const trips = digest.trips.filter((t) => t.startedAt < cut);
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

async function firstFix(serverId: string, deviceId: number): Promise<Date | null> {
	const r = await kmQueryLong<{ t: number }>(
		`SELECT (extract(epoch FROM fixtime) * 1000)::float8 AS t FROM km_pruned
		 WHERE server_id = $1 AND deviceid = $2 ORDER BY fixtime LIMIT 1`,
		[serverId, deviceId]
	);
	return r.rows.length ? new Date(Number(r.rows[0].t)) : null;
}

/** 512 m: the far end of a way, at a quarter of the rows of the lines' tier. */
const FAR_TIER = 9;

async function farthest(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	place: [number, number] | undefined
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

/** The whole answer of a period that is over is kept, like its months. */
export function queryReview(
	tz: string,
	serverId: string,
	deviceId: number,
	period: ReviewPeriod,
	now: Date = new Date()
): Promise<ReviewData> {
	const device = deviceRefKey({ serverId, deviceId });
	const from = zonedMidnight(tz, periodBounds(shiftPeriod(period, -1)).first)!.getTime();
	const to = zonedMidnight(tz, periodBounds(period).next)!.getTime();
	return keep(
		`r|${device}|${tz}|${periodKey(period)}`,
		device,
		from,
		to,
		() => makeReview(tz, serverId, deviceId, period, now),
		(r) => r.drawnFrom
	).then((r) => r.data);
}

const monthOf = (day: string): ReviewPeriod => parseReviewPeriod(day.slice(0, 7))!;

/**
 * The first drive on record beyond `month`, going back (-1) or on (1) month by
 * month; `month` itself is read already and has `held`.
 */
async function driveBeyond(
	tz: string,
	serverId: string,
	deviceId: number,
	month: ReviewPeriod,
	held: Trip[],
	step: -1 | 1,
	since: Date,
	now: Date
): Promise<Trip | undefined> {
	const [first, last] = [isoDate(tz, since), isoDate(tz, now)];
	let trips = held;
	while (!trips.length) {
		month = shiftPeriod(month, step);
		const bounds = periodBounds(month);
		if (bounds.next <= first || bounds.first > last) return undefined;
		[{ trips }] = await readPeriods(tz, serverId, deviceId, [month], since, now);
	}
	return trips.at(step === 1 ? 0 : -1);
}

async function makeReview(
	tz: string,
	serverId: string,
	deviceId: number,
	period: ReviewPeriod,
	now: Date
): Promise<{ data: ReviewData; drawnFrom: [number, number] | null }> {
	const { first, next } = periodBounds(period);
	const from = zonedMidnight(tz, first)!;
	const end = zonedMidnight(tz, next)!;
	const today = isoDate(tz, now);
	const running = first <= today && today < next;
	const since = await firstFix(serverId, deviceId);
	const sinceDay = since ? isoDate(tz, since) : null;

	const all = daysBetween(first, next);
	const days = all.filter((d) => d <= today);
	const prevPeriod = shiftPeriod(period, -1);
	const prev = periodBounds(prevPeriod);
	const prevFrom = zonedMidnight(tz, prev.first)!;
	const prevDays = daysBetween(prev.first, prev.next);
	// A running period is set against as many days of the one before, up to the
	// same time of day; a period still to come against nothing.
	const fits = !running || days.length <= prevDays.length;
	const covered = !!since && sinceDay! < prev.first && days.length > 0 && fits;
	const prevCut = running
		? zonedMidnight(tz, prevDays[days.length - 1] ?? prev.first)!.getTime() + intoDay(tz, now)
		: from.getTime();

	// The stays at both edges need the drives on either side of the period.
	const lead = covered ? prevPeriod : shiftPeriod(monthOf(first), -1);
	const tail = monthOf(next);
	const none: MonthDigest = { trips: [], hours: [] };
	const [digest, leading, trailing] = since
		? await readPeriods(tz, serverId, deviceId, [period, lead, tail], since, now)
		: [none, none, none];
	const before = since && covered ? leading : null;
	const [drivePrior, driveAfter] =
		since && since < end && from <= now
			? await Promise.all([
					driveBeyond(
						tz,
						serverId,
						deviceId,
						monthOf(periodBounds(lead).first),
						leading.trips,
						-1,
						since,
						now
					),
					driveBeyond(tz, serverId, deviceId, tail, trailing.trips, 1, since, now)
				])
			: [];

	const places = frequentPlaces(digest.trips);
	const cut = Math.min(end.getTime(), now.getTime());
	const [far, prevFar, cells] = await Promise.all([
		farthest(serverId, deviceId, from, end, places[0]),
		covered ? farthest(serverId, deviceId, prevFrom, new Date(prevCut), places[0]) : null,
		since && days.length
			? newCells(serverId, deviceId, from, new Date(cut), prevFrom, new Date(prevCut))
			: null
	]);

	const cur = summarise(digest, end.getTime());
	const present = new Set(digest.hours.map(([day]) => day));
	const hours = {
		weekday: { days: 0, s: new Array<number>(24).fill(0) },
		weekend: { days: 0, s: new Array<number>(24).fill(0) }
	};
	const kind = (day: string) => (weekday(day) < 5 ? hours.weekday : hours.weekend);
	// Only days on record count: a day before the first fix is not a day without driving.
	for (const d of days) if (sinceDay && d >= sinceDay) kind(d).days++;
	for (const [day, hour, s] of digest.hours) kind(day).s[hour] += Math.round(s);

	let was: ReviewData['before'] = null;
	if (before) {
		const s = summarise(before, prevCut);
		was = {
			...s.figures,
			farthestM: prevFar,
			newCells: cells && sinceDay! < prev.first ? cells[1] : null,
			period: periodKey(prevPeriod),
			days: running ? days.length : prevDays.length
		};
	}

	const stays = staysOf(
		[...(drivePrior ? [drivePrior] : []), ...digest.trips, ...(driveAfter ? [driveAfter] : [])],
		{ from: from.getTime(), end: end.getTime(), now: now.getTime() },
		TRIP_GAP_S * 1000
	);

	const data: ReviewData = {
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
			.sort()
			.map((day) => [day, cur.byDay.get(day)?.distanceM ?? 0, cur.byDay.get(day)?.first ?? null]),
		hours,
		places,
		stays
	};
	// A later drive is what ends the last stay; without one that is still open.
	const drawnFrom: [number, number] | null = driveAfter
		? [(drivePrior?.endedAt ?? from.getTime()) - PAD_MS, driveAfter.startedAt + PAD_MS]
		: null;
	return { data, drawnFrom };
}

// ── Track ────────────────────────────────────────────────────────────────────

/** Points a track may have before the next coarser tier is taken. */
export const TRACK_MAX = 60_000;
/** The finest tier asked for: 128 m for a month, 256 m for a year. */
const TRACK_TIER = { month: 7, year: 8 } as const;
const COARSEST_TIER = 12;
/** A silent stretch longer than this that was not driven at a steady chord is a gap. */
const BREAK_M = 1500;
const BREAK_S = 120;
/** Faster than this across BREAK_M is a bad position. */
const JUMP_MS = 111;

/** Fixes (epoch s, lon, lat) as delta-coded runs, broken between drives and at gaps. */
export function encodeTrack(rows: readonly { t: number; lon: number; lat: number }[]): number[][] {
	const runs: number[][] = [];
	let run: number[] = [];
	let prev: { t: number; lon: number; lat: number } | null = null;
	let px = 0;
	let py = 0;
	for (const r of rows) {
		let broken = !prev;
		if (prev) {
			const dt = r.t - prev.t;
			const d = metres([prev.lon, prev.lat], [r.lon, r.lat]);
			broken = dt > TRIP_GAP_S || (d > BREAK_M && (dt > BREAK_S || d > JUMP_MS * dt));
		}
		const x = Math.round(r.lon * 1e5);
		const y = Math.round(r.lat * 1e5);
		if (broken) {
			if (run.length > 2) runs.push(run);
			run = [x, y];
		} else if (x !== px || y !== py) run.push(x - px, y - py);
		px = x;
		py = y;
		prev = r;
	}
	if (run.length > 2) runs.push(run);
	return runs;
}

export async function queryReviewTrack(
	tz: string,
	serverId: string,
	deviceId: number,
	period: ReviewPeriod
): Promise<ReviewTrack> {
	const { first, next } = periodBounds(period);
	const from = zonedMidnight(tz, first)!;
	const to = zonedMidnight(tz, next)!;
	const device = deviceRefKey({ serverId, deviceId });
	return keep(`t|${device}|${tz}|${periodKey(period)}`, device, +from, +to, async () => {
		for (let tier: number = TRACK_TIER[period.kind]; ; tier++) {
			// One row over the cap says the tier is too fine.
			const r = await kmQueryLong<{ t: number; lon: number; lat: number }>(
				`SELECT extract(epoch FROM fixtime)::float8 AS t, ST_X(geom) AS lon, ST_Y(geom) AS lat
				 FROM km_pruned
				 WHERE server_id = $1 AND deviceid = $2 AND d_log2 >= ${tier}
				   AND fixtime >= $3 AND fixtime < $4 AND ${NOT_NULL_ISLAND}
				 ORDER BY fixtime
				 LIMIT ${TRACK_MAX + 1}`,
				[serverId, deviceId, from.toISOString(), to.toISOString()]
			);
			if (r.rows.length <= TRACK_MAX || tier === COARSEST_TIER)
				return { runs: encodeTrack(r.rows.slice(0, TRACK_MAX)), tier };
		}
	});
}
