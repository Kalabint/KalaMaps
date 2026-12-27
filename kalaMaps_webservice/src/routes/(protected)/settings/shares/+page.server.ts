import type { Actions, PageServerLoad } from './$types';
import { fail } from '@sveltejs/kit';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { audit } from '$lib/server/security/audit';
import { requireAdmin } from '$lib/server/security/permissions';
import { createShareToken, setShareTokenSecret, shareBase } from '$lib/server/security/shareToken';
import { listDevices, serverNames } from '$lib/server/devices';
import { enabledRelayServerIds } from '$lib/shared/relayDb';
import { publishShareChange } from '$lib/shared/shareBus';
import { parseDeviceRefKey } from '$lib/deviceRef';

/**
 * Admin panel for read-only share links (km_share_tokens). ADMIN-ONLY — same gate
 * as the Users page. Lists every token with its viewable window, validity (eternal
 * when expires_at is NULL), status (active/revoked), visit stats and the copyable
 * /tripshare/<token> link (the raw token is stored on the row for exactly this — an
 * intentional tradeoff). Can mint a new link, soft-revoke one, and
 * reactivate a revoked one, and delete one that is revoked or expired. The admin session IS the authorization here (no Traccar
 * bearer — that gate is only for the machine API).
 */

interface ShareRow {
	token_hash: string;
	token: string;
	server_id: string | null;
	device_id: string;
	device_name: string | null;
	/** The link's connection row exists / could serve it (enabled, token, base URL). */
	conn_exists: boolean;
	conn_enabled: boolean;
	conn_usable: boolean;
	/** The device sends straight here: it needs no connection. */
	pushed: boolean;
	view_from: Date;
	view_to: Date | null;
	expires_at: Date | null;
	revoked_at: Date | null;
	visit_count: number;
	last_visit_at: Date | null;
	created_at: Date;
	expired: boolean;
	revoked: boolean;
	secret_set: boolean;
	places_user_id: string | null;
	made_by: string | null;
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const viewer = requireAdmin(locals);
	const base = shareBase(url);
	const r = await kmQuery<ShareRow>(
		// The device name of (server, device). A link without a server names its device
		// only when one server alone has that number.
		`SELECT t.token_hash, t.token, t.server_id, t.device_id,
		        CASE WHEN t.server_id IS NOT NULL THEN
		               (SELECT d.name FROM km_devices d
		                 WHERE d.server_id = t.server_id AND d.device_id = t.device_id)
		             ELSE
		               (SELECT min(d.name) FROM km_devices d
		                 WHERE d.device_id = t.device_id HAVING count(*) = 1)
		        END AS device_name,
		        (c.server_id IS NOT NULL) AS conn_exists,
		        COALESCE(c.enabled, false) AS conn_enabled,
		        COALESCE(c.enabled AND c.service_token IS NOT NULL AND c.service_token <> ''
		                 AND COALESCE(c.internal_base, c.api_url) IS NOT NULL, false) AS conn_usable,
		        (c.server_id IS NULL AND EXISTS (SELECT 1 FROM km_devices d
		                 WHERE d.server_id = t.server_id AND d.device_id = t.device_id
		                   AND NOT d.disabled AND d.source <> 'traccar')) AS pushed,
		        t.view_from, t.view_to, t.expires_at, t.revoked_at,
		        t.visit_count, t.last_visit_at, t.created_at,
		        (t.expires_at IS NOT NULL AND t.expires_at <= now()) AS expired,
		        (t.revoked_at IS NOT NULL) AS revoked,
		        (t.secret_hash IS NOT NULL) AS secret_set,
		        t.places_user_id,
		        (SELECT u.username FROM km_users u WHERE u.id = t.created_by) AS made_by
		   FROM km_share_tokens t
		   LEFT JOIN km_connections c ON c.server_id = t.server_id
		  ORDER BY t.created_at DESC`
	);
	const enabledCount = (await enabledRelayServerIds()).length;
	// Why a link cannot be served, in one line; null when it can.
	const problem = (row: ShareRow): string | null => {
		if (row.server_id === null)
			return enabledCount === 1 ? null : 'Needs a single enabled connection.';
		if (row.pushed) return null;
		if (!row.conn_exists) return 'Its connection was removed.';
		if (!row.conn_enabled) return 'Its connection is disabled.';
		if (!row.conn_usable) return 'Its connection is not set up for data.';
		return null;
	};
	const devices = await listDevices();
	return {
		shares: r.rows.map((row) => ({
			tokenHash: row.token_hash,
			serverId: row.server_id,
			deviceId: parseInt(row.device_id),
			deviceName: row.device_name,
			problem: problem(row),
			madeBy: row.made_by ?? null,
			viewFrom: row.view_from.toISOString(),
			viewTo: row.view_to ? row.view_to.toISOString() : null,
			// null = eternal (never expires)
			expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
			visitCount: row.visit_count,
			lastVisitAt: row.last_visit_at ? row.last_visit_at.toISOString() : null,
			createdAt: row.created_at.toISOString(),
			expired: row.expired,
			revoked: row.revoked,
			// whether the link asks for a secret; the secret itself is never readable
			protected: row.secret_set,
			// whose place names the link shows: the viewer's own, another account's, or none
			places:
				row.places_user_id === null
					? null
					: Number(row.places_user_id) === viewer.id
						? ('mine' as const)
						: ('other' as const),
			// null when the row predates raw-token storage (nothing copyable to show)
			url: row.token ? `${base}/tripshare/${row.token}` : null
		})),
		// (serverId, id, name, uniqueId) for the device choice; ordered by (server,
		// device_id). device_id repeats across servers, so the page keys on the pair.
		devices: devices.map((d) => ({
			serverId: d.serverId,
			id: d.id,
			name: d.name,
			uniqueId: d.uniqueId ?? null
		})),
		serverNames: await serverNames(),
		// Servers are named in the page only when devices span more than one.
		multiServer: new Set(devices.map((d) => d.serverId)).size > 1
	};
};

export const actions: Actions = {
	// Mint a new share link. The admin session is the authorization — no Traccar
	// bearer (that gate is only for the machine API). ttlSeconds empty => eternal;
	// viewTo empty => live (up to now).
	create: async ({ request, locals, url }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();

		// The device as "serverId:deviceId": device ids repeat across servers.
		const ref = parseDeviceRefKey(String(form.get('device') ?? '').trim());
		if (!ref || !Number.isInteger(ref.deviceId) || ref.deviceId <= 0)
			return fail(400, { createError: 'Select a device.' });
		const { serverId, deviceId } = ref;
		const known = await kmQuery(
			'SELECT 1 FROM km_devices WHERE server_id = $1 AND device_id = $2',
			[serverId, deviceId]
		);
		if (known.rowCount === 0) return fail(400, { createError: 'Select a device.' });

		const viewFromRaw = String(form.get('viewFrom') ?? '').trim();
		if (!viewFromRaw) return fail(400, { createError: 'From is required.' });
		const viewFrom = new Date(viewFromRaw);
		if (isNaN(viewFrom.getTime())) return fail(400, { createError: 'From is not a valid date.' });

		const viewToRaw = String(form.get('viewTo') ?? '').trim();
		let viewTo: Date | null = null;
		if (viewToRaw) {
			viewTo = new Date(viewToRaw);
			if (isNaN(viewTo.getTime())) return fail(400, { createError: 'To is not a valid date.' });
			if (viewTo.getTime() < viewFrom.getTime())
				return fail(400, { createError: 'To must not be before From.' });
		}

		// Validity: 'date' => an absolute expiry from the datetime field; a number
		// => ttl in seconds (preset); empty => eternal.
		const ttlRaw = String(form.get('ttlSeconds') ?? '').trim();
		let ttlSeconds: number | null = null;
		let expiresAtArg: Date | null = null;
		if (ttlRaw === 'date') {
			const expRaw = String(form.get('expiresAt') ?? '').trim();
			if (!expRaw) return fail(400, { createError: 'An expiry date is required.' });
			expiresAtArg = new Date(expRaw);
			if (isNaN(expiresAtArg.getTime()))
				return fail(400, { createError: 'The expiry date is not a valid date.' });
			if (expiresAtArg.getTime() <= Date.now())
				return fail(400, { createError: 'The expiry date must be in the future.' });
		} else if (ttlRaw) {
			ttlSeconds = Number(ttlRaw);
			if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0)
				return fail(400, { createError: 'Validity must be a positive number of seconds.' });
		}

		// Optional secret, free text exactly as typed; empty = an open link.
		const secret = String(form.get('secret') ?? '') || null;

		const { token, expiresAt } = await createShareToken({
			deviceId,
			serverId,
			viewFrom,
			viewTo,
			ttlSeconds,
			expiresAt: expiresAtArg,
			secret,
			placesUserId: form.get('places') === 'on' ? admin.id : null,
			createdBy: admin.id
		});
		await audit(admin, 'share.create', `device:${deviceId}`, {
			serverId,
			viewFrom: viewFrom.toISOString(),
			viewTo: viewTo?.toISOString() ?? null,
			ttlSeconds,
			expiresAt: expiresAtArg?.toISOString() ?? null,
			protected: secret !== null
		});
		return {
			created: true,
			createdUrl: `${shareBase(url)}/tripshare/${token}`,
			createdExpiresAt: expiresAt ? expiresAt.toISOString() : null
		};
	},

	// Soft-revoke: the link 404s / WS refuses, but the row STAYS so it can be
	// reactivated. Keyed by token_hash (what the admin table carries).
	revoke: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const tokenHash = String(form.get('tokenHash') ?? '').trim();
		if (!tokenHash) return fail(400, { revokeError: 'Missing token reference' });
		const r = await kmQuery<{ device_id: string }>(
			`UPDATE km_share_tokens SET revoked_at = now() WHERE token_hash = $1 RETURNING device_id`,
			[tokenHash]
		);
		if (r.rowCount === 0) return fail(404, { revokeError: 'Share link not found' });
		await audit(admin, 'share.revoke', `device:${r.rows[0].device_id}`, {
			token_hash_prefix: tokenHash.slice(0, 12)
		});
		publishShareChange();
		return { revoked: true };
	},

	// Undo a revoke — the link works again (subject to its expiry, if any).
	reactivate: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const tokenHash = String(form.get('tokenHash') ?? '').trim();
		if (!tokenHash) return fail(400, { revokeError: 'Missing token reference' });
		const r = await kmQuery<{ device_id: string }>(
			`UPDATE km_share_tokens SET revoked_at = NULL WHERE token_hash = $1 RETURNING device_id`,
			[tokenHash]
		);
		if (r.rowCount === 0) return fail(404, { revokeError: 'Share link not found' });
		await audit(admin, 'share.reactivate', `device:${r.rows[0].device_id}`, {
			token_hash_prefix: tokenHash.slice(0, 12)
		});
		return { reactivated: true };
	},

	// Remove a link for good. Only one that no longer works (revoked or expired): an
	// active link is revoked first, so a working link is never deleted by one click.
	delete: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const tokenHash = String(form.get('tokenHash') ?? '').trim();
		if (!tokenHash) return fail(400, { deleteError: 'Missing token reference' });
		const r = await kmQuery<{ device_id: string; server_id: string | null }>(
			`DELETE FROM km_share_tokens
			  WHERE token_hash = $1
			    AND (revoked_at IS NOT NULL OR (expires_at IS NOT NULL AND expires_at <= now()))
			 RETURNING device_id, server_id`,
			[tokenHash]
		);
		if (r.rowCount === 0) {
			const exists = await kmQuery('SELECT 1 FROM km_share_tokens WHERE token_hash = $1', [
				tokenHash
			]);
			return exists.rowCount
				? fail(409, { deleteError: 'Revoke the link first.' })
				: fail(404, { deleteError: 'Share link not found' });
		}
		await audit(admin, 'share.delete', `device:${r.rows[0].device_id}`, {
			token_hash_prefix: tokenHash.slice(0, 12),
			serverId: r.rows[0].server_id
		});
		publishShareChange();
		return { deleted: true };
	},

	// "Show place names": on shows the names of whoever switches it on, never another's.
	setPlaces: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const tokenHash = String(form.get('tokenHash') ?? '').trim();
		if (!tokenHash) return fail(400, { placesError: 'Missing token reference' });
		const on = form.get('places') === 'on';
		const r = await kmQuery<{ device_id: string }>(
			`UPDATE km_share_tokens SET places_user_id = $2 WHERE token_hash = $1 RETURNING device_id`,
			[tokenHash, on ? admin.id : null]
		);
		if (r.rowCount === 0) return fail(404, { placesError: 'Share link not found' });
		await audit(admin, 'share.setplaces', `device:${r.rows[0].device_id}`, {
			token_hash_prefix: tokenHash.slice(0, 12),
			on
		});
		return { placesSet: true };
	},

	// Change an existing link's validity in place (same token/URL): a preset ttl
	// sets expires_at = now + ttl; 'unlimited' clears it (NULL). Nothing chosen is
	// refused, so an untouched select cannot make a link unlimited.
	setValidity: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const tokenHash = String(form.get('tokenHash') ?? '').trim();
		if (!tokenHash) return fail(400, { validityError: 'Missing token reference' });
		const ttlRaw = String(form.get('ttlSeconds') ?? '').trim();
		let expiresAt: Date | null = null;
		if (!ttlRaw) return fail(400, { validityError: 'Choose a validity.' });
		if (ttlRaw !== 'unlimited') {
			const ttl = Number(ttlRaw);
			if (!Number.isFinite(ttl) || ttl <= 0)
				return fail(400, { validityError: 'Validity is not valid.' });
			expiresAt = new Date(Date.now() + ttl * 1000);
		}
		const r = await kmQuery<{ device_id: string }>(
			`UPDATE km_share_tokens SET expires_at = $2 WHERE token_hash = $1 RETURNING device_id`,
			[tokenHash, expiresAt]
		);
		if (r.rowCount === 0) return fail(404, { validityError: 'Share link not found' });
		await audit(admin, 'share.setvalidity', `device:${r.rows[0].device_id}`, {
			token_hash_prefix: tokenHash.slice(0, 12),
			expiresAt: expiresAt?.toISOString() ?? null
		});
		publishShareChange();
		return { validitySet: true };
	},

	// Change the viewable WINDOW of an existing link in place — what the recipient may
	// see, not the link's validity. from is required; to empty => live (open-ended, up to
	// now). The token's device and expiry are untouched.
	setWindow: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const tokenHash = String(form.get('tokenHash') ?? '').trim();
		if (!tokenHash) return fail(400, { windowError: 'Missing token reference' });

		const fromRaw = String(form.get('viewFrom') ?? '').trim();
		if (!fromRaw) return fail(400, { windowError: 'A start time is required.' });
		const viewFrom = new Date(fromRaw);
		if (isNaN(viewFrom.getTime())) return fail(400, { windowError: 'Invalid start time.' });

		const toRaw = String(form.get('viewTo') ?? '').trim();
		let viewTo: Date | null = null;
		if (toRaw) {
			viewTo = new Date(toRaw);
			if (isNaN(viewTo.getTime())) return fail(400, { windowError: 'Invalid end time.' });
			if (viewTo.getTime() < viewFrom.getTime())
				return fail(400, { windowError: 'End time must be after the start time.' });
		}

		const r = await kmQuery<{ device_id: string }>(
			`UPDATE km_share_tokens SET view_from = $2, view_to = $3 WHERE token_hash = $1
			 RETURNING device_id`,
			[tokenHash, viewFrom, viewTo]
		);
		if (r.rowCount === 0) return fail(404, { windowError: 'Share link not found' });
		await audit(admin, 'share.setwindow', `device:${r.rows[0].device_id}`, {
			token_hash_prefix: tokenHash.slice(0, 12),
			viewFrom: viewFrom.toISOString(),
			viewTo: viewTo?.toISOString() ?? null
		});
		publishShareChange();
		return { windowSet: true };
	},

	// Set (or replace) a link's secret in place. Changing it signs every viewer out
	// of that link. Empty is refused; clearing is its own action.
	setSecret: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const tokenHash = String(form.get('tokenHash') ?? '').trim();
		if (!tokenHash) return fail(400, { secretError: 'Missing token reference' });
		const secret = String(form.get('secret') ?? '');
		if (!secret) return fail(400, { secretError: 'Enter a secret.' });
		if (!(await setShareTokenSecret(tokenHash, secret)))
			return fail(404, { secretError: 'Share link not found' });
		await audit(admin, 'share.setsecret', 'share-link', {
			token_hash_prefix: tokenHash.slice(0, 12)
		});
		return { secretSet: true };
	},

	// Remove a link's secret: the link is open to anyone holding it again.
	clearSecret: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const tokenHash = String(form.get('tokenHash') ?? '').trim();
		if (!tokenHash) return fail(400, { secretError: 'Missing token reference' });
		if (!(await setShareTokenSecret(tokenHash, null)))
			return fail(404, { secretError: 'Share link not found' });
		await audit(admin, 'share.clearsecret', 'share-link', {
			token_hash_prefix: tokenHash.slice(0, 12)
		});
		return { secretCleared: true };
	}
};
