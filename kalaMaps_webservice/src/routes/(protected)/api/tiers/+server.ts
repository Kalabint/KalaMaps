import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listTiers, replaceTiers, validateTiers, type Tier } from '$lib/server/tiers';
import { audit } from '$lib/server/security/audit';

export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	return json({ tiers: await listTiers() });
}

export async function PUT(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const body = await event.request.json().catch(() => null);
	if (!body || !Array.isArray(body.tiers)) throw error(400, 'Body must be { "tiers": [...] }');

	const tiers = body.tiers as Tier[];
	const invalid = validateTiers(tiers);
	if (invalid) throw error(400, invalid);

	await replaceTiers(tiers);
	await audit(admin, 'tiers-update', 'km_tiers', { count: tiers.length });
	return json({ tiers: await listTiers() });
}
