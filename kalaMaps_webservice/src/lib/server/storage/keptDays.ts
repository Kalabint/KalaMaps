/**
 * km_kept_days: what storage/keptTrips.ts draws from a closed part of a day,
 * one row per part and kind, written by the first who needs it. A row answers
 * only for the rows it was drawn from: the same stamp, the same code, and no
 * rewrite job of km_pruned since. The rules are in docs/design/drives.md, "Kept".
 */
import { createHash } from 'node:crypto';
import { kmQuery, kmQueryLong } from './kalamapsDb';
import {
	MOVING_KMH,
	PULSE_FLEET_SQL,
	PULSE_SERIES_SQL,
	PULSE_SLOTS_SQL,
	PULSE_TRIPS_SQL,
	SERIES_BUCKET_S,
	SPEED_ACC_M
} from './pulse';
import type { DriveRules } from '$lib/shared/trips';
import { logger } from '$lib/logger';

/** Raise when keptTrips shapes a value differently; the statements count by themselves. */
const FORMAT = 1;
const CODE = JSON.stringify([
	FORMAT,
	PULSE_TRIPS_SQL,
	PULSE_SLOTS_SQL,
	PULSE_SERIES_SQL,
	PULSE_FLEET_SQL,
	SPEED_ACC_M,
	MOVING_KMH,
	SERIES_BUCKET_S
]);

/** A value drawn by other code or other drive rules is made anew. */
export const versionOf = ({ tripGapS, minTripM, stopS }: DriveRules): string =>
	createHash('md5')
		.update(JSON.stringify([CODE, tripGapS, minTripM, stopS]))
		.digest('hex');

/** d drives, s slots, p series, f the all-devices list's share. */
export type Kind = 'd' | 's' | 'p' | 'f';

/** A closed part as it was found, before its rows were read. */
export interface KeptPart {
	deviceId: number;
	/** The window starts it: its start is the caller's own, not a cut. */
	head: boolean;
	/** The row read before it, null without one. */
	prev: string | null;
	from: string;
	to: string;
	/** Of its rows. */
	stamp: string;
	/** The database's time when the stamp was taken. */
	seen: string;
	/** The drive rules its rows are read by; one for all parts of a call. */
	rules: DriveRules;
}

/**
 * The rows that still hold. A rewrite that keeps every time gets past the stamp;
 * the pruner's jobs report those, also the ones run while no web service was up.
 */
export const KEPT_SQL = `
	WITH rewrite AS MATERIALIZED (
		SELECT params->>'server_id' AS server_id,
		       CASE WHEN jsonb_array_length(CASE jsonb_typeof(params->'device_ids')
		              WHEN 'array' THEN params->'device_ids' ELSE '[]' END) > 0 THEN params->'device_ids'
		            WHEN params->>'device_id' IS NOT NULL THEN jsonb_build_array(params->'device_id')
		       END AS devices,
		       CASE WHEN jsonb_typeof(params->'from') = 'number'
		            THEN to_timestamp((params->>'from')::float8) AT TIME ZONE 'UTC' END AS since,
		       CASE WHEN jsonb_typeof(params->'to') = 'number'
		            THEN to_timestamp((params->>'to')::float8) AT TIME ZONE 'UTC' END AS until,
		       CASE WHEN status IN ('running', 'cancel_requested') THEN 'infinity' ELSE finished_at END AS at
		FROM km_jobs
		WHERE kind IN ('pruner.reprune', 'pruner.rebuild', 'pruner.backfill')
		  AND (finished_at IS NOT NULL OR status IN ('running', 'cancel_requested'))
	)
	SELECT w.n::int AS n, k.value
	FROM unnest($2::bigint[], $3::text[], $4::boolean[], $5::text[], $6::text[], $7::text[], $8::text[])
	     WITH ORDINALITY AS w(device_id, kind, head, part_to, part_from, prev, stamp, n)
	JOIN km_kept_days k
	  ON k.server_id = $1 AND k.device_id = w.device_id AND k.kind = w.kind
	 AND k.head = w.head AND k.part_to = w.part_to::timestamp
	WHERE k.part_from = w.part_from::timestamp
	  AND k.prev IS NOT DISTINCT FROM w.prev::timestamp
	  AND k.stamp = w.stamp AND k.version = $9
	  AND NOT EXISTS (
		SELECT FROM rewrite r
		WHERE r.at > k.made_at
		  AND (r.server_id IS NULL OR r.server_id = k.server_id)
		  AND (r.devices IS NULL
		       OR k.device_id IN (SELECT d::bigint FROM jsonb_array_elements_text(r.devices) d))
		  AND (r.since IS NULL OR r.until IS NULL
		       OR (k.part_to >= r.since AND COALESCE(k.prev, k.part_from) <= r.until))
	  )`;

/**
 * One row per part; a device that is deleted gets none, though its read may still
 * be running. An older read never replaces a younger one.
 */
export const KEEP_SQL = `
	INSERT INTO km_kept_days AS k
	       (server_id, device_id, kind, head, part_to, part_from, prev, stamp, version, made_at, value)
	SELECT $1, $2, $3, w.head, w.part_to::timestamp, w.part_from::timestamp, w.prev::timestamp,
	       w.stamp, $4, w.seen::timestamptz, w.value::json
	FROM unnest($5::boolean[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[])
	     AS w(head, part_to, part_from, prev, stamp, seen, value)
	WHERE NOT EXISTS (SELECT FROM km_deleted_devices WHERE server_id = $1 AND device_id = $2)
	ON CONFLICT (server_id, device_id, kind, head, part_to) DO UPDATE SET
	       part_from = EXCLUDED.part_from, prev = EXCLUDED.prev, stamp = EXCLUDED.stamp,
	       version = EXCLUDED.version, made_at = EXCLUDED.made_at, value = EXCLUDED.value
	WHERE k.made_at <= EXCLUDED.made_at`;

/**
 * The values held for `wanted`, in its order, undefined where none is; from one
 * statement. A store that cannot be read holds nothing.
 */
export async function readKept(
	serverId: string,
	wanted: (KeptPart & { kind: Kind })[]
): Promise<unknown[]> {
	const out: unknown[] = new Array(wanted.length);
	if (!wanted.length) return out;
	try {
		const r = await kmQueryLong<{ n: number; value: unknown }>(KEPT_SQL, [
			serverId,
			wanted.map((w) => w.deviceId),
			wanted.map((w) => w.kind),
			wanted.map((w) => w.head),
			wanted.map((w) => w.to),
			wanted.map((w) => w.from),
			wanted.map((w) => w.prev),
			wanted.map((w) => w.stamp),
			versionOf(wanted[0].rules)
		]);
		for (const row of r.rows) out[row.n - 1] = row.value;
	} catch (e) {
		logger.warn('km_kept_days: not read', { error: String(e) });
	}
	return out;
}

/** Keeps one device's values of one kind. A failed write costs the next reader, not this one. */
export async function writeKept(
	serverId: string,
	kind: Kind,
	values: (KeptPart & { value: unknown })[]
): Promise<void> {
	if (!values.length) return;
	try {
		await kmQuery(KEEP_SQL, [
			serverId,
			values[0].deviceId,
			kind,
			versionOf(values[0].rules),
			values.map((v) => v.head),
			values.map((v) => v.to),
			values.map((v) => v.from),
			values.map((v) => v.prev),
			values.map((v) => v.stamp),
			values.map((v) => v.seen),
			values.map((v) => JSON.stringify(v.value))
		]);
	} catch (e) {
		logger.warn('km_kept_days: not written', { error: String(e) });
	}
}
