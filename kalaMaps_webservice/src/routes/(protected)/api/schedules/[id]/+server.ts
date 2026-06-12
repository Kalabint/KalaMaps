import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { updateSchedule, deleteSchedule } from '$lib/server/schedules';
import { audit } from '$lib/server/security/audit';

export async function PUT(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid schedule id');
	const body = await event.request.json().catch(() => null);
	if (!body || typeof body.kind !== 'string' || typeof body.cron !== 'string')
		throw error(400, 'Body must be { kind, cron, params?, enabled? }');

	const result = await updateSchedule(
		id,
		{ kind: body.kind, params: body.params ?? {}, cron: body.cron, enabled: body.enabled ?? true },
		admin.id
	);
	if (result.invalid) throw error(400, result.invalid);

	await audit(admin, 'schedule-update', `schedule:${id}`, { kind: body.kind, cron: body.cron });
	return json({ schedule: result.schedule });
}

export async function DELETE(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid schedule id');
	await deleteSchedule(id);
	await audit(admin, 'schedule-delete', `schedule:${id}`);
	return new Response(null, { status: 204 });
}
