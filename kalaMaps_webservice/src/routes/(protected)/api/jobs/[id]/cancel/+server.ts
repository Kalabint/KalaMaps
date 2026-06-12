import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { cancelJob } from '$lib/server/jobs';
import { audit } from '$lib/server/security/audit';

export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid job id');

	const failed = await cancelJob(id);
	if (failed) throw error(400, failed);

	await audit(admin, 'job-cancel', `job:${id}`);
	return json({ ok: true });
}
