import { error, json, type RequestEvent } from '@sveltejs/kit';
import { resolveSoleTraccarRelay } from '$lib/shared/relayDb';
import { validateShareToken } from '$lib/server/security/shareToken';
import { KNOTS_TO_KMH } from '$lib/shared/units';
import { logger } from '$lib/logger';

/**
 * Token-gated track data (PUBLIC). Serves ONLY the token's device, clamped to the
 * token's viewable window — both read server-side from the token row. Query
 * params are ignored: the window is not client-controllable.
 *
 * Positions come from Traccar (the device is not in km_positions) via the sole
 * enabled connection's service token — the same server-side fetch as
 * /api/live-bridge. Bounded deviceId+from+to only; never a `limit` param.
 */

const MAX_POINTS = 1500;

interface TrackPoint {
	latitude: number;
	longitude: number;
	fixTime: string;
	/** Ground speed in km/h (Traccar reports knots; converted here). */
	speed: number;
	/** Heading, degrees clockwise from north (0 when Traccar omits it). */
	course: number;
	/** Altitude in metres (Traccar `altitude`; 0 when omitted/invalid). */
	altitude: number;
}

/** Even-stride downsample that always keeps the first and last fix. */
function downsample(points: TrackPoint[]): TrackPoint[] {
	if (points.length <= MAX_POINTS) return points;
	const stride = Math.ceil(points.length / MAX_POINTS);
	const out: TrackPoint[] = [];
	for (let i = 0; i < points.length; i += stride) out.push(points[i]);
	const last = points[points.length - 1];
	if (out[out.length - 1] !== last) out.push(last);
	return out;
}

export async function GET(event: RequestEvent) {
	const scope = await validateShareToken(event.params.token!);
	if (!scope) throw error(404, 'Not found');

	// Window is authoritative from the row. viewTo null = up to now (live).
	const from = scope.viewFrom;
	const to = scope.viewTo ?? new Date();

	const relay = await resolveSoleTraccarRelay();
	if (!relay) {
		logger.error('share track: no sole Traccar relay available');
		throw error(503, 'Upstream unavailable');
	}

	let raw: unknown;
	try {
		const url =
			`${relay.restApiBase}/positions?deviceId=${scope.deviceId}` +
			`&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
		const res = await fetch(url, {
			headers: { Authorization: `Bearer ${relay.serviceToken}`, Accept: 'application/json' }
		});
		if (!res.ok) {
			logger.warn('share track: Traccar positions fetch not ok', {
				deviceId: scope.deviceId,
				status: res.status
			});
			throw error(502, 'Upstream fetch failed');
		}
		raw = await res.json();
	} catch (err) {
		// Re-throw SvelteKit HttpErrors; wrap anything else.
		if (err && typeof err === 'object' && 'status' in err) throw err;
		logger.error('share track: Traccar fetch error', {
			deviceId: scope.deviceId,
			message: err instanceof Error ? err.message : String(err)
		});
		throw error(502, 'Upstream fetch failed');
	}

	const points: TrackPoint[] = (Array.isArray(raw) ? raw : [])
		.map((p) => {
			const speedKnots = Number(p?.speed);
			const course = Number(p?.course);
			const altitude = Number(p?.altitude);
			return {
				latitude: Number(p?.latitude),
				longitude: Number(p?.longitude),
				fixTime: String(p?.fixTime),
				// Speed stays knots through the pipeline; the public view wants km/h.
				speed: Number.isFinite(speedKnots) ? speedKnots * KNOTS_TO_KMH : 0,
				course: Number.isFinite(course) ? course : 0,
				altitude: Number.isFinite(altitude) ? altitude : 0
			};
		})
		// Drop invalid and Traccar's 0/0 "no fix" placeholder.
		.filter(
			(p) =>
				Number.isFinite(p.latitude) &&
				Number.isFinite(p.longitude) &&
				!(p.latitude === 0 && p.longitude === 0) &&
				p.fixTime !== 'null'
		)
		.sort((a, b) => new Date(a.fixTime).getTime() - new Date(b.fixTime).getTime());

	const positions = downsample(points);
	const latest = positions.length ? positions[positions.length - 1] : null;

	return json(
		{
			deviceId: scope.deviceId,
			from: from.toISOString(),
			to: to.toISOString(),
			positions,
			latest
		},
		{ headers: { 'Cache-Control': 'no-store' } }
	);
}
