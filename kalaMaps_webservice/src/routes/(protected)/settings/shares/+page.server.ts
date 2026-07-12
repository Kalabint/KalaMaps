import type { Actions, PageServerLoad } from './$types';
import { fail } from '@sveltejs/kit';
import { env } from '$env/dynamic/public';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { audit } from '$lib/server/security/audit';
import { requireAdmin } from '$lib/server/security/permissions';

/**
 * Admin panel for read-only share links (km_share_tokens). ADMIN-ONLY — same gate
 * as the Users page. Lists every minted token with its viewable window, expiry,
 * visit stats and the copyable /w/<token> link (the raw token is stored on the row
 * for exactly this — an intentional tradeoff), and can revoke one.
 */

interface ShareRow {
	token_hash: string;
	token: string;
	device_id: string;
	device_name: string | null;
	view_from: Date;
	view_to: Date | null;
	expires_at: Date;
	visit_count: number;
	last_visit_at: Date | null;
	created_at: Date;
	expired: boolean;
}

function shareBase(): string {
	return (env.PUBLIC_SHARE_BASE || 'https://maps.example.com').replace(/\/+$/, '');
}

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);
	const base = shareBase();
	const r = await kmQuery<ShareRow>(
		`SELECT t.token_hash, t.token, t.device_id,
		        (SELECT d.name FROM km_devices d WHERE d.device_id = t.device_id LIMIT 1) AS device_name,
		        t.view_from, t.view_to, t.expires_at,
		        t.visit_count, t.last_visit_at, t.created_at,
		        (t.expires_at <= now()) AS expired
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
			expiresAt: row.expires_at.toISOString(),
			visitCount: row.visit_count,
			lastVisitAt: row.last_visit_at ? row.last_visit_at.toISOString() : null,
			createdAt: row.created_at.toISOString(),
			expired: row.expired,
			// null when the row predates raw-token storage (nothing copyable to show)
			url: row.token ? `${base}/w/${row.token}` : null
		}))
	};
};

export const actions: Actions = {
	revoke: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const tokenHash = String(form.get('tokenHash') ?? '').trim();
		if (!tokenHash) return fail(400, { revokeError: 'Missing token reference' });
		const r = await kmQuery<{ device_id: string }>(
			`DELETE FROM km_share_tokens WHERE token_hash = $1 RETURNING device_id`,
			[tokenHash]
		);
		if (r.rowCount === 0)
			return fail(404, { revokeError: 'Share link not found (already revoked?)' });
		await audit(admin, 'share.revoke', `device:${r.rows[0].device_id}`, {
			token_hash_prefix: tokenHash.slice(0, 12)
		});
		return { revoked: true };
	}
};
