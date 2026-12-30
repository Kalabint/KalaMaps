import { error, json, type RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { clientGone } from '$lib/server/clientGone';
import {
	holdStream,
	naiveUtcOf,
	observationChunks,
	parseCursor,
	pulledStream,
	STREAM_RETRY_S
} from '$lib/server/observations';
import { requireDeviceParam } from '$lib/server/security/permissions';

/**
 * GET /api/observations?device=[&from=&to=&table=raw|pruned&reconstructed=1&every=&limit=&after=]
 *
 * The stored observations of one device as NDJSON (lib/server/observations.ts, docs/api.md),
 * the whole history unless narrowed, streamed or in pages of `limit`.
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const q = event.url.searchParams;

	const time = (value: string | null, name: string) => {
		if (value === null) return null;
		const at = naiveUtcOf(value);
		if (at === null) {
			throw error(400, `${name} must be an ISO 8601 time with offset; send + as %2B`);
		}
		return at;
	};
	const count = (value: string | null, name: string) => {
		if (value === null) return null;
		const n = Number(value);
		if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1) {
			throw error(400, `${name} must be a whole number from 1`);
		}
		return n;
	};
	const from = time(q.get('from'), 'from');
	const to = time(q.get('to'), 'to');
	const limit = count(q.get('limit'), 'limit');
	const every = count(q.get('every'), 'every') ?? 1;
	const table = q.get('table');
	if (table !== null && table !== 'raw' && table !== 'pruned') {
		throw error(400, 'table must be raw or pruned');
	}
	const cursor = q.get('after');
	const after = cursor === null ? null : parseCursor(cursor);
	if (cursor !== null && after === null) throw error(400, 'after must be a cursor of an answer');
	const reconstructed = q.get('reconstructed') === '1';

	const key = event.locals.apiKey;
	const release = key ? holdStream(key.id) : () => {};
	if (!release) {
		return json(
			{ message: 'This key already has an answer of observations open.' },
			{ status: 429, headers: { 'retry-after': String(STREAM_RETRY_S) } }
		);
	}

	const gone = clientGone(event);
	const chunks = observationChunks(
		{ serverId, deviceId, from, to, after, limit, table, reconstructed, every },
		gone.signal
	);
	const logged = (async function* () {
		try {
			yield* chunks;
		} catch (e) {
			logger.error('API /api/observations failed', {
				error: e instanceof Error ? e.message : String(e)
			});
			throw e;
		}
	})();
	const body = pulledStream(logged, gone.signal, () => {
		gone.done();
		release();
	});
	return new Response(body, {
		headers: {
			'content-type': 'application/x-ndjson; charset=utf-8',
			'cache-control': 'no-store'
		}
	});
}
