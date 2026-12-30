/**
 * The walk over a device's stored time, in windows of a bounded number of rows, each to be
 * read by a statement of its own: nothing sorts the whole set, no transaction is held
 * while the client downloads and no answer is built in memory. Used by the GPX export
 * (deviceExport.ts) and the raw data access (observations.ts).
 */
import { kmQuery } from '$lib/server/storage/kalamapsDb';

export const DEVICE = 'server_id = $1 AND deviceid = $2';

export interface TimeWindow {
	/** WHERE terms of one of the tables; `params` are theirs, further ones go after them. */
	where: string;
	params: unknown[];
}

/**
 * The windows from `from` to `to` (naive UTC text, `to` inclusive), oldest first. A window
 * ends at the time of the row `size` further on in whichever table gets there first, found
 * by the (server_id, deviceid, fixtime) indexes: empty stretches cost nothing, and a
 * window never holds much more than that many rows.
 */
export async function* timeWindows(
	tables: readonly string[],
	serverId: string,
	deviceId: number,
	size: number,
	from: string | null,
	to: string | null
): AsyncGenerator<TimeWindow> {
	const bound = to === null ? [] : [to];
	let start: string | null = from ?? '-infinity';

	while (start !== null) {
		const rest =
			`${DEVICE} AND fixtime >= $3::timestamp` + (bound.length ? ' AND fixtime <= $4' : '');
		const ends = tables.map(
			(t) => `(SELECT fixtime FROM ${t} WHERE ${rest} ORDER BY fixtime OFFSET ${size} LIMIT 1)`
		);
		const found: { rows: { next: string | null }[] } = await kmQuery<{ next: string | null }>(
			// more rows at one instant than a window holds: the window is that instant
			`SELECT CASE WHEN n IS NOT NULL
			   THEN greatest(n, $3::timestamp + interval '1 microsecond') END::text AS next
			 FROM (SELECT least(${ends.join(', ')}) AS n) e`,
			[serverId, deviceId, start, ...bound]
		);
		const next: string | null = found.rows[0]?.next ?? null;

		const params = [serverId, deviceId, start, ...bound, ...(next === null ? [] : [next])];
		yield {
			where: rest + (next === null ? '' : ` AND fixtime < $${params.length}`),
			params
		};
		start = next;
	}
}
