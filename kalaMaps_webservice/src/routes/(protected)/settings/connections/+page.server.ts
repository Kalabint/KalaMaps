import type { Actions, PageServerLoad } from './$types';
import { fail } from '@sveltejs/kit';
import {
	listConnections,
	duplicateServerPairs,
	upsertConnection,
	deleteConnection,
	getDataSource
} from '$lib/server/connections';
import {
	syncServerDevices,
	setCoverage,
	setProcessingFlag,
	countPhones
} from '$lib/server/devices';
import { syncServerUsers, type UserSyncResult } from '$lib/server/users';
import { getOidcDiscovery } from '$lib/server/config';
import { getEffectiveSetting } from '$lib/server/settings';
import { audit } from '$lib/server/security/audit';
import { requireAdmin } from '$lib/server/security/permissions';
import { autoRegister, serverId } from '$lib/server/osmand';
import { probeTraccar, testTraccarToken } from '$lib/server/traccarToken';
import type { QrParams } from '$lib/shared/phoneQr';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);
	return {
		connections: await listConnections(),
		duplicates: await duplicateServerPairs(),
		autoRegister: await autoRegister(),
		phoneServerId: serverId(),
		phoneCount: await countPhones(),
		qrParams: (await getEffectiveSetting('osmand.qr_params')) as QrParams
	};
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

		const internalBase = String(form.get('internalBase') ?? '').trim() || null;
		const oidcIssuer = String(form.get('oidcIssuer') ?? '').trim() || null;
		const oidcEnabled = form.get('oidcEnabled') === 'on';

		await upsertConnection({
			serverId,
			name: String(form.get('name') ?? '').trim(),
			apiUrl: String(form.get('apiUrl') ?? '').trim() || null,
			internalBase,
			serviceToken: String(form.get('serviceToken') ?? ''),
			oidcIssuer,
			oidcClientId: String(form.get('oidcClientId') ?? '').trim() || null,
			oidcClientSecret: String(form.get('oidcClientSecret') ?? ''),
			oidcRedirectUri: String(form.get('oidcRedirectUri') ?? '').trim() || null,
			oidcEnabled,
			enabled: form.get('enabled') === 'on'
		});
		await audit(admin, 'connection-save', `connection:${serverId}`, {
			enabled: form.get('enabled') === 'on',
			oidcEnabled
		});

		// The login page hides the button when discovery fails, so say it here, while the
		// admin is still signed in. The save stands: the provider may only be down.
		let oidcError: string | null = null;
		if (oidcEnabled && oidcIssuer) {
			try {
				await getOidcDiscovery(internalBase || oidcIssuer, oidcIssuer);
			} catch (err) {
				oidcError = err instanceof Error ? err.message : 'OIDC discovery failed';
			}
		}
		return { saved: serverId, oidcError };
	},

	// The guide's first step: does a Traccar answer at this address, seen from
	// KalaMaps' server? Reads only.
	checkTraccar: async ({ request, locals }) => {
		requireAdmin(locals);
		const form = await request.formData();
		const address = String(form.get('address') ?? '').trim();
		if (!address)
			return { traccarCheck: { ok: false, base: '', error: "Enter Traccar's address first." } };
		return { traccarCheck: await probeTraccar(address) };
	},

	// Ask Traccar whether it accepts the token in the form, before it is saved. A
	// blank token field on an existing connection tests the stored token. Reads
	// only; nothing is written.
	testToken: async ({ request, locals }) => {
		requireAdmin(locals);
		const form = await request.formData();
		const apiUrl = String(form.get('apiUrl') ?? '').trim();
		let token = String(form.get('serviceToken') ?? '').trim();
		if (!token) {
			const stored = await getDataSource(String(form.get('serverId') ?? '').trim());
			token = stored?.serviceToken ?? '';
		}
		if (!apiUrl)
			return { tokenTest: { ok: false, error: 'Enter the API URL first.', expiresAt: null } };
		if (!token) return { tokenTest: { ok: false, error: 'Paste a token first.', expiresAt: null } };
		return { tokenTest: await testTraccarToken(apiUrl, token) };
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

	// Pull the device registry AND the user roster (with device grants) for a
	// data-source connection from its Traccar. Users need the row's OIDC issuer
	// to key accounts; a user-sync failure is partial success (devices synced).
	sync: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const serverId = String(form.get('serverId') ?? '').trim();
		if (!serverId) return fail(400, { syncError: 'Missing server id' });
		const ds = await getDataSource(serverId);
		if (!ds)
			return fail(400, {
				syncError: 'This connection needs an API URL and a service token before it can sync.'
			});

		let devices: { total: number; created: { id: number; name: string }[] };
		try {
			devices = await syncServerDevices(ds.serverId, ds.apiUrl, ds.serviceToken);
		} catch (err) {
			return fail(502, {
				syncError: err instanceof Error ? err.message : 'Device sync failed'
			});
		}

		let u: UserSyncResult | null = null;
		let userSyncError: string | null = null;
		let pendingApproval = false;
		if (ds.oidcIssuer) {
			// Approval mode mirrors the OIDC login path: synced accounts arrive
			// disabled unless auto-enable is on.
			const autoEnable = (await getEffectiveSetting('webservice.oidc_auto_enable')) === true;
			try {
				u = await syncServerUsers(
					ds.serverId,
					ds.apiUrl,
					ds.serviceToken,
					ds.oidcIssuer,
					autoEnable
				);
				pendingApproval = u.created > 0 && !autoEnable;
			} catch (err) {
				userSyncError = err instanceof Error ? err.message : 'User sync failed';
			}
		}

		const windowDays =
			Math.floor(Number(await getEffectiveSetting('loader.coverage_window_days'))) || 180;

		await audit(admin, 'connection-sync', `connection:${serverId}`, {
			devices: devices.total,
			newDevices: devices.created.length,
			users: u?.users ?? 0,
			usersCreated: u?.created ?? 0,
			usersSkipped: u?.skippedUsername ?? 0,
			grants: u?.grants ?? 0,
			grantErrors: u?.grantErrors ?? 0
		});

		return {
			synced: true,
			serverId,
			devices: devices.total,
			newDevices: devices.created,
			users: u?.users ?? null,
			usersCreated: u?.created ?? 0,
			usersSkipped: u?.skippedUsername ?? 0,
			grants: u?.grants ?? 0,
			grantErrors: u?.grantErrors ?? 0,
			usersUnavailable: !ds.oidcIssuer,
			pendingApproval,
			userSyncError,
			windowDays
		};
	},

	// Coverage onboarding for devices a sync just created (they enter disabled):
	// apply one coverage mode to the whole batch.
	coverage: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const serverId = String(form.get('serverId') ?? '').trim();
		if (!serverId) return fail(400, { coverageError: 'Missing server id' });
		const mode = String(form.get('mode') ?? '');
		if (mode !== 'all' && mode !== 'window')
			return fail(400, { coverageError: 'Invalid coverage mode' });
		const deviceIds = form
			.getAll('deviceIds')
			.map((v) => parseInt(String(v)))
			.filter((n) => Number.isInteger(n));

		// The h3 opt-in rides along with the coverage choice. No lock check: that lock
		// governs USER mutability, and requireAdmin above means the actor is an admin.
		const h3 = form.get('h3') === 'on';

		for (const id of deviceIds) {
			await setCoverage(serverId, id, mode);
			if (h3) await setProcessingFlag(serverId, id, 'h3', true);
		}
		await audit(admin, 'devices-coverage-bulk', `connection:${serverId}`, {
			mode,
			count: deviceIds.length,
			h3
		});
		const windowDays =
			Math.floor(Number(await getEffectiveSetting('loader.coverage_window_days'))) || 180;
		return { coverageApplied: deviceIds.length, coverageMode: mode, windowDays, h3Applied: h3 };
	}
};
