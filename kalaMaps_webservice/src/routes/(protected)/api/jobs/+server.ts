import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listJobs, createJob } from '$lib/server/jobs';
import { audit } from '$lib/server/security/audit';

export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	const q = event.url.searchParams;
	const jobs = await listJobs({
		kind: q.get('kind') ?? undefined,
		status: q.get('status') ?? undefined,
		limit: q.get('limit') ? parseInt(q.get('limit')!) : undefined
	});
	return json({ jobs });
}

export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const body = await event.request.json().catch(() => null);
	if (!body || typeof body.kind !== 'string')
		throw error(400, 'Body must be { "kind": "...", "params": {...} }');

	const result = await createJob(body.kind, body.params ?? {}, admin.id);
	if (result.invalid) throw error(400, result.invalid);
	// The existing job rides along so the caller can name it.
	if (result.conflict)
		return json({ message: result.conflict, existing: result.existing }, { status: 409 });

	await audit(admin, 'job-create', `job:${result.job!.id}`, {
		kind: body.kind,
		params: body.params ?? {}
	});
	return json({ job: result.job }, { status: 201 });
}
