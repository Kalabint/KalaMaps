import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listSchedules, createSchedule } from '$lib/server/schedules';
import { audit } from '$lib/server/security/audit';

export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	return json({ schedules: await listSchedules() });
}

export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const body = await event.request.json().catch(() => null);
	if (!body || typeof body.kind !== 'string' || typeof body.cron !== 'string')
		throw error(400, 'Body must be { kind, cron, params?, enabled? }');

	const result = await createSchedule(
		{ kind: body.kind, params: body.params ?? {}, cron: body.cron, enabled: body.enabled ?? true },
		admin.id
	);
	if (result.invalid) throw error(400, result.invalid);

	await audit(admin, 'schedule-create', `schedule:${result.schedule!.id}`, {
		kind: body.kind,
		cron: body.cron
	});
	return json({ schedule: result.schedule }, { status: 201 });
}
