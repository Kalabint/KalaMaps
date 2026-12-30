import { error, json, type RequestEvent } from '@sveltejs/kit';
import { clientGone } from '$lib/server/clientGone';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryAheadFixes, queryAnchorPasses } from '$lib/server/storage/groove';
import {
	aheadProfile,
	aheadWindows,
	grooveMatch,
	MAX_AHEAD_ANCHORS,
	passRows,
	thinAnchors,
	type Anchor
} from '$lib/utils/liveGroove';

/** Most anchors a body may carry: 400 km at ANCHOR_M; thinned to MAX_ANCHORS before the read. */
const MAX_BODY_ANCHORS = 2000;

/**
 * POST /api/groove?device=serverId:deviceId  Body: { anchors: Anchor[], departed?: boolean, ahead?: Anchor[] }
 *
 * The drive so far as anchorsFrom's anchors (t epoch ms ascending, lon, lat,
 * heading h, metres m), against the device's own grooves on that path
 * (liveGroove.grooveFor). History is km_pruned before the first anchor.
 * `departed` (default false): anchor 0 is a departure that was seen, so past
 * trips are timed from their departures too. False for a drive joined mid-route,
 * where a stop on the way must not retime them.
 * `ahead` (optional): anchors on the way ahead with the times expected there; the
 * answer's `ahead` is the groove at them, as far as enough of its members went.
 *
 * The read is cancelled when the browser goes away. event.request.signal will
 * not do it: it aborts only while the body is still arriving, and this body is
 * read before the query, so from then on a cancelled fetch aborts nothing.
 */
export async function POST(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const gone = clientGone(event);
	try {
		const body: unknown = await event.request.json().catch(() => {
			throw error(400, 'Request body must be JSON');
		});
		const {
			anchors: raw,
			departed = false,
			ahead: rawAhead = []
		} = (body ?? {}) as Record<string, unknown>;
		const anchors = thinAnchors(parseAnchors(raw, 'anchors'));
		const ahead = thinAnchors(parseAnchors(rawAhead, 'ahead'), MAX_AHEAD_ANCHORS);
		if (typeof departed !== 'boolean') throw error(400, 'departed must be a boolean');
		const record =
			anchors.length >= 2
				? await queryAnchorPasses(serverId, deviceId, anchors, anchors[0].t, gone.signal)
				: [];
		const { result, members } = grooveMatch(anchors, passRows(anchors, record), record, departed);
		if (result.groove && ahead.length) {
			const windows = aheadWindows(anchors, ahead, members);
			const further = await queryAheadFixes(
				serverId,
				deviceId,
				windows,
				record,
				anchors[0].t,
				gone.signal
			);
			result.ahead = aheadProfile(anchors, ahead, members, result.groove.minute * 60, further);
		}
		return json(result);
	} catch (e) {
		// The client went away: nobody reads the answer, and the query was cancelled.
		if (gone.signal.aborted) return new Response(null, { status: 499 });
		throw e;
	} finally {
		gone.done();
	}
}

function parseAnchors(raw: unknown, name: string): Anchor[] {
	if (!Array.isArray(raw) || raw.length > MAX_BODY_ANCHORS)
		throw error(400, `${name} must be an array of at most ${MAX_BODY_ANCHORS}`);
	const out: Anchor[] = [];
	for (const a of raw) {
		const { t, lon, lat, h, m } = (a ?? {}) as Record<string, unknown>;
		const v = [t, lon, lat, h, m];
		if (!v.every((x) => typeof x === 'number' && Number.isFinite(x)))
			throw error(400, 'each anchor needs finite t, lon, lat, h, m');
		if (out.length && (t as number) < out[out.length - 1].t)
			throw error(400, `${name} must be in time order`);
		out.push({
			t: t as number,
			lon: lon as number,
			lat: lat as number,
			h: h as number,
			m: m as number
		});
	}
	return out;
}
