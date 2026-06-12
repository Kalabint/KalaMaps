import { json, error, type RequestEvent } from '@sveltejs/kit';
import { appQuery } from '$lib/server/storage/appDb';
import { getEffectiveSetting } from '$lib/server/settings';
import { createJob } from '$lib/server/jobs';
import { audit } from '$lib/server/security/audit';
import { logger } from '$lib/logger';

/**
 * Per-device processing consent. Turning ON requires the service's
 * opt_in_allowed gate (admins bypass); turning OFF always works and enqueues
 * the service's purge_device job.
 */

async function requireDeviceAccess(event: RequestEvent): Promise<number> {
	const user = event.locals.user!;
	const deviceId = parseInt(event.params.id!);
	if (isNaN(deviceId)) throw error(400, 'Invalid device id');

	const exists = await appQuery('SELECT 1 FROM km_devices_meta WHERE device_id = $1', [deviceId]);
	if (exists.rowCount === 0) throw error(404, 'Unknown device');

	if (!user.isAdmin) {
		const access = await appQuery(
			'SELECT 1 FROM km_device_access WHERE user_id = $1 AND device_id = $2',
			[user.id, deviceId]
		);
		if (access.rowCount === 0) throw error(403, 'No access to this device');
	}
	return deviceId;
}

async function currentFlags(deviceId: number): Promise<{ h3: boolean; mobista: boolean }> {
	const r = await appQuery(
		'SELECT proc_h3, proc_mobista FROM km_devices_meta WHERE device_id = $1',
		[deviceId]
	);
	return { h3: r.rows[0].proc_h3, mobista: r.rows[0].proc_mobista };
}

async function optInAllowed(): Promise<{ h3: boolean; mobista: boolean }> {
	return {
		h3: (await getEffectiveSetting('fuposta.opt_in_allowed')) === true,
		mobista: (await getEffectiveSetting('mobista.opt_in_allowed')) === true
	};
}

export async function GET(event: RequestEvent) {
	const deviceId = await requireDeviceAccess(event);
	const flags = await currentFlags(deviceId);
	return json({ ...flags, optInAllowed: await optInAllowed() });
}

export async function PUT(event: RequestEvent) {
	const user = event.locals.user!;
	const deviceId = await requireDeviceAccess(event);
	const body = await event.request.json().catch(() => null);
	if (!body || (body.h3 === undefined && body.mobista === undefined))
		throw error(400, 'Body must set h3 and/or mobista');

	const before = await currentFlags(deviceId);
	const allowed = await optInAllowed();
	const gates: { name: 'h3' | 'mobista'; col: string; purgeKind: string }[] = [
		{ name: 'h3', col: 'proc_h3', purgeKind: 'fuposta.purge_device' },
		{ name: 'mobista', col: 'proc_mobista', purgeKind: 'mobista.purge_device' }
	];

	for (const gate of gates) {
		const next = body[gate.name];
		if (next === undefined || typeof next !== 'boolean' || next === before[gate.name]) continue;

		// Turning ON: non-admins need the admin opt-in gate
		if (next && !user.isAdmin && !allowed[gate.name]) {
			throw error(403, `Opt-in for ${gate.name} is not allowed by the admin`);
		}

		await appQuery(`UPDATE km_devices_meta SET ${gate.col} = $2 WHERE device_id = $1`, [
			deviceId,
			next
		]);

		// Opt-out = purge: derived data is deleted, not just no longer extended
		if (!next) {
			const purge = await createJob(gate.purgeKind, { device_id: deviceId }, user.id);
			if (purge.conflict) {
				logger.info('Purge already pending', { deviceId, kind: gate.purgeKind });
			}
		}

		await audit(user, 'device-processing-update', `device:${deviceId}`, {
			gate: gate.name,
			enabled: next
		});
	}

	const flags = await currentFlags(deviceId);
	return json({ ...flags, optInAllowed: allowed });
}
