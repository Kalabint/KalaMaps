import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceAccess } from '$lib/server/security/permissions';
import { getProcessingFlags, setProcessingFlag } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';
import { audit } from '$lib/server/security/audit';

/**
 * Per-device processing consent (h3). fuposta.opt_in_allowed is the admin's lock
 * on user mutability: while it is off, only an admin may move the gate — in
 * EITHER direction, so a user cannot opt out any more than they can opt in.
 * Admins always bypass it. Turning OFF needs no job from here — the h3 ingestor
 * detects the exit on its next devscan and self-enqueues a fuposta.rebuild (its
 * reconcile is the single choke point ALL exits funnel through, including device
 * disable/delete).
 */

async function optInAllowed(): Promise<{ h3: boolean }> {
	return { h3: (await getEffectiveSetting('fuposta.opt_in_allowed')) === true };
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
	if (body.h3 === undefined || typeof body.h3 !== 'boolean') throw error(400, 'Body must set h3');

	const before = (await getProcessingFlags(serverId, id))!;
	const allowed = await optInAllowed();
	const next: boolean = body.h3;

	if (next !== before.h3) {
		if (!user.isAdmin && !allowed.h3) {
			throw error(403, 'The h3 gate is admin-locked — only an admin can change it');
		}

		await setProcessingFlag(serverId, id, 'h3', next);
		await audit(user, 'device-processing-update', `device:${serverId}:${id}`, {
			gate: 'h3',
			enabled: next
		});
	}

	const flags = await getProcessingFlags(serverId, id);
	return json({ ...flags, optInAllowed: allowed });
}
