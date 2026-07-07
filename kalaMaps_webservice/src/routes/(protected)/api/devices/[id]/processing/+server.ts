import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceAccess } from '$lib/server/security/permissions';
import { getProcessingFlags, setProcessingFlag } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';
import { createJob } from '$lib/server/jobs';
import { audit } from '$lib/server/security/audit';
import { logger } from '$lib/logger';
import { MOBISTA_ENABLED } from '$lib/server/config';

/**
 * Per-device processing consent. Turning ON requires the service's
 * opt_in_allowed gate (admins bypass); turning OFF always works and enqueues
 * the service's purge_device job.
 */

async function optInAllowed(): Promise<{ h3: boolean; mobista: boolean }> {
	return {
		h3: (await getEffectiveSetting('fuposta.opt_in_allowed')) === true,
		// this service is gated off — never advertise opt-in
		mobista: MOBISTA_ENABLED && (await getEffectiveSetting('mobista.opt_in_allowed')) === true
	};
}

function deviceId(event: RequestEvent): number {
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid device id');
	return id;
}

// device_id is unique only within a server, so every action is scoped by serverId:
// GET reads it from ?server=, PUT from the JSON body. Required either way.
function serverParam(event: RequestEvent): string {
	const s = event.url.searchParams.get('server');
	if (!s) throw error(400, 'Missing ?server=');
	return s;
}

export async function GET(event: RequestEvent) {
	const id = deviceId(event);
	const serverId = serverParam(event);
	await requireDeviceAccess(event.locals, serverId, id);
	const flags = await getProcessingFlags(serverId, id);
	return json({ ...flags, optInAllowed: await optInAllowed() });
}

export async function PUT(event: RequestEvent) {
	const user = event.locals.user!;
	const id = deviceId(event);
	const body = await event.request.json().catch(() => null);
	const serverId = typeof body?.serverId === 'string' ? body.serverId : null;
	if (!serverId) throw error(400, 'Body must include serverId');
	await requireDeviceAccess(event.locals, serverId, id);
	if (body.h3 === undefined && body.mobista === undefined)
		throw error(400, 'Body must set h3 and/or mobista');

	const before = (await getProcessingFlags(serverId, id))!;
	const allowed = await optInAllowed();
	// purgeKind null = the service reconciles opt-out itself (no job from here). The h3
	// ingestor detects the exit on its next devscan and self-enqueues a fuposta.rebuild
	// (the device-blind agg cannot subtract one device — reconcile is the single choke
	// point ALL exits funnel through, including device disable/delete, so the job is
	// queued there and not here). This service is not a reconciling ingestor, so it still
	// needs an explicit purge job.
	const gates: { name: 'h3' | 'mobista'; purgeKind: string | null }[] = [
		{ name: 'h3', purgeKind: null },
		// the gate only exists when the sidecar is enabled (MOBISTA_ENABLED)
		...(MOBISTA_ENABLED ? [{ name: 'mobista' as const, purgeKind: 'mobista.purge_device' }] : [])
	];

	for (const gate of gates) {
		const next = body[gate.name];
		if (next === undefined || typeof next !== 'boolean' || next === before[gate.name]) continue;

		if (next && !user.isAdmin && !allowed[gate.name]) {
			throw error(403, `Opt-in for ${gate.name} is not allowed by the admin`);
		}

		await setProcessingFlag(serverId, id, gate.name, next);

		// Opt-out = purge: derived data is deleted, not just no longer extended
		if (!next && gate.purgeKind) {
			const purge = await createJob(
				gate.purgeKind,
				{ server_id: serverId, device_id: id },
				user.id
			);
			if (purge.conflict) {
				logger.info('Purge already pending', { serverId, deviceId: id, kind: gate.purgeKind });
			}
		}

		await audit(user, 'device-processing-update', `device:${serverId}:${id}`, {
			gate: gate.name,
			enabled: next
		});
	}

	const flags = await getProcessingFlags(serverId, id);
	return json({ ...flags, optInAllowed: allowed });
}
