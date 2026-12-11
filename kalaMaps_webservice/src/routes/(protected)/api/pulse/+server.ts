import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { getUserDeviceRefs, getAllDeviceRefs } from '$lib/server/devices';
import { parseDeviceRefKey, deviceRefKey, type DeviceRef } from '$lib/deviceRef';
import {
	queryPulseDays,
	queryPulseTrips,
	queryPulseSeries,
	queryPulseTail,
	queryPulseCellDiscovery,
	queryPulseSpeedBands,
	pulseDayLabels,
	zonedMidnight,
	isoDate
} from '$lib/server/storage/pulse';
import { queryPulseRoutine } from '$lib/server/storage/pulseRoutine';
import {
	clampDays,
	groupByDeviceKey,
	shiftDay,
	nextLocalDay,
	sanitiseZone
} from '$lib/utils/pulseWindow';

/**
 * GET /api/pulse — the activity summary behind /statistics.
 *
 * Query params (all optional):
 *   tz        IANA zone the day buckets are cut on. Defaults to the server's.
 *             The caller sends the BROWSER's zone, so "today" is the user's
 *             today; the database's own zone is UTC and is never used for a
 *             day boundary.
 *   server    qualify the device. Required in practice, because a bare
 *             device_id does not identify a device across servers.
 *   device    narrow to one device. Omitted ⇒ every authorized device, which
 *             is what the page's per-device list needs.
 *   days      window length, default 7, capped at 31.
 *
 * AUTHZ: the scope is the session user's authorized devices (admins see all),
 * intersected with whatever the params ask for — a device the user cannot see
 * is never queried, so there is no post-hoc filtering of a wider read. The one
 * exception is explicit: no `device` param means the user's OWN devices, which
 * is a narrower read than a client-chosen list, never a wider one.
 */
export async function GET(event: RequestEvent) {
	const { url } = event;
	const user = event.locals.user;
	const reqId = genReqId();

	const granted: DeviceRef[] = user!.isAdmin
		? await getAllDeviceRefs()
		: await getUserDeviceRefs(user!.id);
	if (granted.length === 0) {
		return json({ tz: 'UTC', from: null, to: null, days: [], devices: [], today: null });
	}

	const timeZone = sanitiseZone(url.searchParams.get('tz'));
	const serverFilter = url.searchParams.get('server');
	const deviceParam = url.searchParams.get('device');

	// Narrow the GRANT, never widen it.
	let scope = granted;
	if (serverFilter) scope = scope.filter((d) => d.serverId === serverFilter);
	if (deviceParam) {
		const ref = parseDeviceRefKey(deviceParam);
		// A bare "12" also selects it, matching the other device APIs.
		const match = ref
			? scope.filter((d) => d.serverId === ref.serverId && d.deviceId === ref.deviceId)
			: scope.filter((d) => d.deviceId === Number(deviceParam));
		if (match.length === 0) throw error(403, 'Not authorised for this device');
		scope = match;
	}
	if (scope.length === 0) {
		return json({ tz: timeZone, from: null, to: null, days: [], devices: [], today: null });
	}

	const days = clampDays(url.searchParams.get('days'));
	const now = new Date();
	// The window covers `days` LOCAL days ending today. Both bounds are local
	// midnights, so the label walk spans exactly `days` entries: passing the
	// "now" instant instead would make the last day partial and (as measured)
	// emit days-1 labels while dropping today entirely.
	const todayLabel = isoDate(timeZone, now);
	const firstDay = shiftDay(timeZone, todayLabel, -(days - 1));
	const from = zonedMidnight(timeZone, firstDay) ?? new Date(now.getTime() - days * 86400_000);
	// Upper bound is the END of today, not its start: today's data must be in.
	const to =
		zonedMidnight(timeZone, nextLocalDay(timeZone, todayLabel)) ??
		new Date(now.getTime() + 86_400_000);

	logger.debug(`API /api/pulse [${reqId}]`, {
		userId: user!.id,
		devices: scope.length,
		days,
		tz: timeZone
	});

	// Group by server: one query per server the scope touches. The composite
	// key is the device identity (deviceRef.ts), so two servers carrying the
	// same id stay separate rows instead of being summed together.
	const byServer = new Map<string, number[]>();
	for (const d of scope) {
		const list = byServer.get(d.serverId) ?? [];
		list.push(d.deviceId);
		byServer.set(d.serverId, list);
	}

	// Per-device detail only for a single requested device.
	const primary = deviceParam ? scope[0] : null;
	// Speed bands, new cells and the live tail fail on their own: null, and the
	// page leaves that card out. Trips and series are the page, so they fail it.
	const part = <T>(name: string, p: Promise<T>): Promise<T | null> =>
		p.catch((e) => {
			logger.warn(`API /api/pulse [${reqId}] ${name} failed`, { error: String(e) });
			return null;
		});
	const detailP = primary
		? Promise.all([
				queryPulseTrips(timeZone, primary.serverId, primary.deviceId, from, to),
				queryPulseSeries(timeZone, primary.serverId, primary.deviceId, from, to),
				part(
					'speedBands',
					queryPulseSpeedBands(timeZone, primary.serverId, primary.deviceId, from, to)
				),
				part(
					'cellDiscovery',
					queryPulseCellDiscovery(primary.serverId, primary.deviceId, timeZone, todayLabel)
				),
				part('tail', queryPulseTail(primary.serverId, primary.deviceId)),
				// Rolling 7 d vs the 56 d before (not the page's day range).
				part('routine', queryPulseRoutine(primary.serverId, primary.deviceId, timeZone, now))
			]).then(([trips, series, speedBands, cellDiscovery, tail, routine]) => ({
				trips,
				series,
				speedBands,
				cellDiscovery,
				tail,
				routine
			}))
		: Promise.resolve(null);

	const [results, detail] = await Promise.all([
		Promise.all(
			[...byServer].map(([serverId, ids]) => queryPulseDays(timeZone, serverId, ids, from, to))
		),
		detailP
	]);
	const deviceDays = results.flat();

	// Re-key the per-device rows onto the COMPOSITE identity before handing them
	// out — groupByDeviceKey's docstring is the explanation for why this join
	// cannot match on deviceId alone.
	const byKey = groupByDeviceKey(deviceDays);

	return json({
		tz: timeZone,
		from: from.toISOString(),
		to: to.toISOString(),
		today: todayLabel,
		days: pulseDayLabels(timeZone, from, to),
		devices: scope.map((d) => ({
			key: deviceRefKey(d),
			serverId: d.serverId,
			deviceId: d.deviceId,
			byDay: byKey.get(deviceRefKey(d)) ?? []
		})),
		detail
	});
}
