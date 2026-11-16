import { error, json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { simEngine, SIM_TABLES, isDevSimEnabled } from '$lib/server/simEngine';
import type { SimTable, SimMode } from '$lib/server/simEngine';
import { authorizeDevices } from '$lib/server/security/permissions';

export async function GET(event: RequestEvent) {
	if (!isDevSimEnabled()) throw error(403, 'dev mode required');
	const authResult = await authorizeDevices(event);
	if (!authResult.authorized) throw error(401, authResult.reason ?? 'Unauthorized');
	return json(simEngine.getStatus());
}

export async function POST(event: RequestEvent) {
	if (!isDevSimEnabled()) throw error(403, 'dev mode required');
	const authResult = await authorizeDevices(event);
	if (!authResult.authorized) throw error(401, authResult.reason ?? 'Unauthorized');

	const body = await event.request.json().catch(() => null);
	if (!body || typeof body.action !== 'string') throw error(400, 'Missing action');

	switch (body.action) {
		case 'start': {
			const { startServertime, table, mode, rowsPerSec } = body;

			if (!startServertime) throw error(400, 'Missing startServertime');

			const parsedStart = new Date(startServertime);
			if (isNaN(parsedStart.getTime())) throw error(400, 'Invalid startServertime');

			const resolvedTable: SimTable = SIM_TABLES.includes(table)
				? (table as SimTable)
				: 'tc_positions';
			const resolvedMode: SimMode = mode === 'row' ? 'row' : 'time';
			const resolvedRowsPerSec =
				typeof rowsPerSec === 'number' && rowsPerSec > 0 ? Math.min(rowsPerSec, 100) : 5;
			const resolvedLoop = body.loop === true;

			// dev sim is server-blind (simulates into tc_positions by bare id)
			const deviceIds = authResult.allowedDevices?.map((r) => r.deviceId) ?? [];
			if (deviceIds.length === 0) throw error(403, 'No authorized devices');

			await simEngine.start({
				startServertime: parsedStart,
				deviceIds,
				table: resolvedTable,
				mode: resolvedMode,
				rowsPerSec: resolvedRowsPerSec,
				loop: resolvedLoop
			});

			return json(simEngine.getStatus());
		}

		case 'stop': {
			simEngine.stop();
			return json(simEngine.getStatus());
		}

		case 'scrub': {
			const deltaMs = typeof body.deltaMs === 'number' ? body.deltaMs : 0;
			await simEngine.scrub(deltaMs);
			return json(simEngine.getStatus());
		}

		case 'rate': {
			const n = typeof body.rowsPerSec === 'number' ? body.rowsPerSec : 5;
			simEngine.setRate(n);
			return json(simEngine.getStatus());
		}

		default:
			throw error(400, `Unknown action: ${body.action}`);
	}
}
