/**
 * The demo data's two taxis (DEMO_TAXIS): the loop of demo/people/taxi.csv.gz is driven
 * round after round, and the fixes that have become due go in as every phone's do
 * (ingest). A round is DEMO_LOOP_MS long and knows no calendar, as demo/demo_people.py
 * lays it, so the ids are those of the history the loader writes: a fix sent twice, after
 * a restart or by a second process, adds nothing.
 *
 * A timer that runs only while such a device exists. Where each goes on from is read from
 * km_positions each time: its newest fix, a day back at most.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { logger } from '$lib/logger';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { ingest, parseJson, serverId } from '$lib/server/osmand';
import { DEMO_LOOP_MS, DEMO_TAXIS, demoDeviceId } from '$lib/shared/demo';

const EVERY_MS = 5000;
const BATCH = 1000;
const DAY_MS = 86_400_000;
/** In the image beside the build, in a checkout beside the webservice's folder. */
const FILES = ['demo/taxi.csv.gz', '../demo/people/taxi.csv.gz'];
/** Column of the file, attribute as KalaMaps reads a Teltonika with OBD (demo_people.py). */
const ATTRIBUTES = [
	['rpm', 'io36', true],
	['throttle', 'io41', true],
	['load', 'io31', true],
	['coolant_c', 'io32', true],
	['volt', 'power', false]
] as const;

export interface Row {
	/** ms since the start of a round. */
	t: number;
	/** The phone app's JSON location, without its timestamp. */
	location: Record<string, unknown>;
}

/** The CSV of the loop: `s`, `lat` and `lon` are differences to the row before. */
export function parseLoop(csv: string): Row[] {
	const [head, ...lines] = csv.trimEnd().split('\n');
	const names = head.split(',');
	let ms = 0;
	let lat = 0;
	let lon = 0;
	return lines.map((line) => {
		const values = line.split(',');
		const r = Object.fromEntries(names.map((n, i) => [n, values[i].trim()]));
		ms += Math.round(Number(r.s) * 1000);
		lat += Number(r.lat);
		lon += Number(r.lon);
		const coords: Record<string, number> = { latitude: lat / 1e5, longitude: lon / 1e5 };
		if (r.speed_kmh) coords.speed = Math.round((Number(r.speed_kmh) / 3.6) * 1000) / 1000; // m/s
		if (r.course) coords.heading = Math.trunc(Number(r.course));
		if (r.altitude_m) coords.altitude = Math.trunc(Number(r.altitude_m));
		if (Number(r.accuracy_m) > 0) coords.accuracy = Number(r.accuracy_m); // 0: none reported
		const extras: Record<string, unknown> = {};
		for (const [column, name, whole] of ATTRIBUTES)
			if (r[column]) extras[name] = whole ? Math.trunc(Number(r[column])) : Number(r[column]);
		if (r.ignition) extras.ignition = r.ignition === '1';
		const location: Record<string, unknown> = { coords, extras };
		if ('speed' in coords) location.is_moving = coords.speed > 0.5;
		return { t: ms, location };
	});
}

/** The loop's fixes with a time in (after, now], oldest first, for the taxi `shiftS` later. */
export function due(
	loop: Row[],
	after: number,
	now: number,
	shiftS: number = 0
): { at: number; row: Row }[] {
	const out: { at: number; row: Row }[] = [];
	const shift = shiftS * 1000;
	let start = Math.floor((after - shift) / DEMO_LOOP_MS) * DEMO_LOOP_MS + shift;
	for (; start <= now; start += DEMO_LOOP_MS)
		for (const row of loop) {
			const at = start + row.t;
			if (at > after && at <= now) out.push({ at, row });
		}
	return out;
}

let loop: Row[] | undefined;

function readLoop(): Row[] {
	if (loop) return loop;
	let missing: unknown;
	for (const file of FILES)
		try {
			return (loop = parseLoop(gunzipSync(readFileSync(file)).toString('utf8')));
		} catch (e) {
			missing = e;
		}
	throw missing;
}

let timer: ReturnType<typeof setInterval> | undefined;
/** Raised by every stop: a send under way then ends after its batch. */
let stops = 0;
let sending = false;
let failing = false;

/** At the start of the web service and after the demo data was added. */
export function startDemoTaxi(): void {
	if (timer) return;
	timer = setInterval(() => void sendDue(), EVERY_MS);
	timer.unref();
	void sendDue();
}

export function stopDemoTaxi(): void {
	clearInterval(timer);
	timer = undefined;
	stops++;
}

/** Sends what has become due; stops the timer where there is no taxi. */
export async function sendDue(now: number = Date.now()): Promise<void> {
	if (sending) return;
	sending = true;
	const mine = stops;
	try {
		const r = await kmQuery<{
			uid: string;
			disabled: boolean;
			loading: boolean;
			newest: string | null;
		}>(
			`SELECT d.unique_id AS uid, d.disabled,
			        EXISTS (SELECT 1 FROM km_jobs WHERE kind = 'loader.demo'
			                 AND status IN ('queued', 'running')) AS loading,
			        (SELECT EXTRACT(EPOCH FROM max(p.fixtime)) * 1000 FROM km_positions p
			          WHERE p.server_id = d.server_id AND p.deviceid = d.device_id) AS newest
			   FROM km_devices d
			  WHERE d.server_id = $1 AND d.unique_id = ANY($2) AND d.source = 'osmand'`,
			[serverId(), DEMO_TAXIS.map((t) => demoDeviceId(t.key))]
		);
		if (stops !== mine) return;
		if (!r.rows.length) return stopDemoTaxi();
		for (const { key, shiftS } of DEMO_TAXIS) {
			const uid = demoDeviceId(key);
			const taxi = r.rows.find((row) => row.uid === uid);
			// while the loader writes the history, the newest fix is yet to come
			if (!taxi || taxi.disabled || taxi.loading) continue;
			const after = Math.max(Math.round(Number(taxi.newest ?? 0)), now - DAY_MS);
			const fixes = due(readLoop(), after, now, shiftS);
			for (let i = 0; i < fixes.length && stops === mine; i += BATCH) {
				const location = fixes
					.slice(i, i + BATCH)
					.map((f) => ({ ...f.row.location, timestamp: f.at }));
				const [, parsed] = parseJson({ device_id: uid, location });
				if ((await ingest(uid, parsed)) !== 'ok') break;
			}
		}
		failing = false;
	} catch (e) {
		if (!failing) logger.warn(`demo taxi: ${e instanceof Error ? e.message : String(e)}`);
		failing = true;
	} finally {
		sending = false;
	}
}
