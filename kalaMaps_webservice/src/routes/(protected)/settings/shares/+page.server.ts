import type { Actions, PageServerLoad } from './$types';
import { fail } from '@sveltejs/kit';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { audit } from '$lib/server/security/audit';
import { requireAdmin } from '$lib/server/security/permissions';
import { createShareToken, shareBase } from '$lib/server/security/shareToken';
import { listDevices } from '$lib/server/devices';

/**
 * Admin panel for read-only share links (km_share_tokens). ADMIN-ONLY — same gate
 * as the Users page. Lists every token with its viewable window, validity (eternal
 * when expires_at is NULL), status (active/revoked), visit stats and the copyable
 * /tripshare/<token> link (the raw token is stored on the row for exactly this — an
 * intentional tradeoff). Can mint a new link, soft-revoke one, and
 * reactivate a revoked one. The admin session IS the authorization here (no Traccar
 * bearer — that gate is only for the machine API).
 */

interface ShareRow {
	token_hash: string;
	token: string;
	device_id: string;
	device_name: string | null;
	view_from: Date;
	view_to: Date | null;
	expires_at: Date | null;
	revoked_at: Date | null;
	visit_count: number;
	last_visit_at: Date | null;
	created_at: Date;
	expired: boolean;
	revoked: boolean;
}

export const load: PageServerLoad = async ({ locals, url }) => {
	requireAdmin(locals);
	const base = shareBase(url);
	const r = await kmQuery<ShareRow>(
		`SELECT t.token_hash, t.token, t.device_id,
		        (SELECT d.name FROM km_devices d WHERE d.device_id = t.device_id LIMIT 1) AS device_name,
		        t.view_from, t.view_to, t.expires_at, t.revoked_at,
		        t.visit_count, t.last_visit_at, t.created_at,
		        (t.expires_at IS NOT NULL AND t.expires_at <= now()) AS expired,
		        (t.revoked_at IS NOT NULL) AS revoked
		   FROM km_share_tokens t
		  ORDER BY t.created_at DESC`
	);
	return {
		shares: r.rows.map((row) => ({
			tokenHash: row.token_hash,
			deviceId: parseInt(row.device_id),
			deviceName: row.device_name,
			viewFrom: row.view_from.toISOString(),
			viewTo: row.view_to ? row.view_to.toISOString() : null,
			// null = eternal (never expires)
			expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
			visitCount: row.visit_count,
			lastVisitAt: row.last_visit_at ? row.last_visit_at.toISOString() : null,
			createdAt: row.created_at.toISOString(),
			expired: row.expired,
			revoked: row.revoked,
			// null when the row predates raw-token storage (nothing copyable to show)
			url: row.token ? `${base}/tripshare/${row.token}` : null
		})),
		// (serverId, id, name) for the create dropdown; ordered by (server, device_id).
		// device_id repeats across servers, so the page keys its rows on the pair.
		devices: (await listDevices()).map((d) => ({ serverId: d.serverId, id: d.id, name: d.name }))
	};
};

export const actions: Actions = {
	// Mint a new share link. The admin session is the authorization — no Traccar
	// bearer (that gate is only for the machine API). ttlSeconds empty => eternal;
	// viewTo empty => live (up to now).
	create: async ({ request, locals, url }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();

		const deviceId = parseInt(String(form.get('deviceId') ?? ''), 10);
		if (!Number.isInteger(deviceId) || deviceId <= 0)
			return fail(400, { createError: 'Select a device.' });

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

		const { token, expiresAt } = await createShareToken({
			deviceId,
			viewFrom,
			viewTo,
			ttlSeconds,
			expiresAt: expiresAtArg
		});
		await audit(admin, 'share.create', `device:${deviceId}`, {
			viewFrom: viewFrom.toISOString(),
			viewTo: viewTo?.toISOString() ?? null,
			ttlSeconds,
			expiresAt: expiresAtArg?.toISOString() ?? null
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
		return { windowSet: true };
	}
};
