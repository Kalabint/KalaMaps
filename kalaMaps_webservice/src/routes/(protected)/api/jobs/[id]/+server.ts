import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { getJob } from '$lib/server/jobs';

export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid job id');
	const job = await getJob(id);
	if (!job) throw error(404, 'Job not found');
	return json({ job });
}
