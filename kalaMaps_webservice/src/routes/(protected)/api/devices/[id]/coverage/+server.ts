import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { setCoverage, type CoverageMode } from '$lib/server/devices';
import { audit } from '$lib/server/security/audit';

/**
 * PUT /api/devices/[id]/coverage  { mode: 'all'|'window'|'disabled', windowDays?: number }
 *
 * Sets the device's coverage demand (km_devices.coverage_window / disabled). Admin
 * only — 'all' triggers a full-history backfill. The loader/pruner reconcile to it
 * on their next tick (declarative demand, no job). Replaces poking km_devices by hand.
 */
export async function PUT(event: RequestEvent) {
	requireAdmin(event.locals);
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid device id');

	const body = await event.request.json().catch(() => null);
	const mode = body?.mode as CoverageMode;
	if (!['all', 'window', 'disabled'].includes(mode))
		throw error(400, "mode must be 'all' | 'window' | 'disabled'");

	let windowDays: number | undefined;
	if (mode === 'window') {
		windowDays = Number(body?.windowDays);
		if (!Number.isFinite(windowDays) || windowDays <= 0)
			throw error(400, 'windowDays must be a positive number for window mode');
	}

	await setCoverage(id, mode, windowDays);
	await audit(event.locals.user!, 'device-coverage-update', `device:${id}`, {
		mode,
		windowDays: windowDays ?? null
	});
	return json({ ok: true, coverage: mode, coverageDays: windowDays ?? null });
}
