import type { Actions, PageServerLoad } from './$types';
import { fail } from '@sveltejs/kit';
import {
	listConnections,
	duplicateServerPairs,
	upsertConnection,
	deleteConnection,
	getDataSource
} from '$lib/server/connections';
import { syncServerDevices } from '$lib/server/devices';
import { audit } from '$lib/server/security/audit';
import { requireAdmin } from '$lib/server/security/permissions';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);
	return { connections: await listConnections(), duplicates: await duplicateServerPairs() };
};

const SLUG = /^[a-z0-9][a-z0-9_-]*$/;

export const actions: Actions = {
	// Create or edit a connection. Secret fields (serviceToken, oidcClientSecret)
	// are write-only: a blank submission preserves the stored secret (handled in
	// upsertConnection), so the form never pre-fills or echoes them.
	save: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const serverId = String(form.get('serverId') ?? '').trim();
		if (!serverId) return fail(400, { saveError: 'Server hash is required' });
		if (!SLUG.test(serverId))
			return fail(400, {
				saveError: 'Server hash must be lowercase: a-z, 0-9, - or _ (start alphanumeric)'
			});

		await upsertConnection({
			serverId,
			name: String(form.get('name') ?? '').trim(),
			apiUrl: String(form.get('apiUrl') ?? '').trim() || null,
			internalBase: String(form.get('internalBase') ?? '').trim() || null,
			serviceToken: String(form.get('serviceToken') ?? ''),
			oidcIssuer: String(form.get('oidcIssuer') ?? '').trim() || null,
			oidcClientId: String(form.get('oidcClientId') ?? '').trim() || null,
			oidcClientSecret: String(form.get('oidcClientSecret') ?? ''),
			oidcRedirectUri: String(form.get('oidcRedirectUri') ?? '').trim() || null,
			oidcEnabled: form.get('oidcEnabled') === 'on',
			enabled: form.get('enabled') === 'on'
		});
		await audit(admin, 'connection-save', `connection:${serverId}`, {
			enabled: form.get('enabled') === 'on',
			oidcEnabled: form.get('oidcEnabled') === 'on'
		});
		return { saved: serverId };
	},

	delete: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const serverId = String(form.get('serverId') ?? '').trim();
		if (!serverId) return fail(400, { deleteError: 'Missing server id' });
		await deleteConnection(serverId);
		await audit(admin, 'connection-delete', `connection:${serverId}`);
		return { deleted: serverId };
	},

	// Pull the device registry for a data-source connection from its Traccar.
	refresh: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const serverId = String(form.get('serverId') ?? '').trim();
		if (!serverId) return fail(400, { refreshError: 'Missing server id' });
		const ds = await getDataSource(serverId);
		if (!ds)
			return fail(400, {
				refreshError: 'This connection needs an API URL and a service token before it can sync.'
			});
		try {
			const count = await syncServerDevices(ds.serverId, ds.apiUrl, ds.serviceToken);
			await audit(admin, 'connection-sync-devices', `connection:${serverId}`, { count });
			return { synced: count, serverId };
		} catch (err) {
			return fail(502, {
				refreshError: err instanceof Error ? err.message : 'Device sync failed'
			});
		}
	}
};
