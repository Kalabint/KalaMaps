import { error, json, type RequestEvent } from '@sveltejs/kit';
import { audit } from '$lib/server/security/audit';
import {
	createKey,
	KEY_LIFETIMES,
	listKeys,
	MAX_KEY_NAME,
	MAX_KEYS_PER_USER,
	type KeyLifetime
} from '$lib/server/security/apiKeys';
import { SESSION_COOKIE } from '$lib/server/security/session';

/**
 * The session user's own access keys. Session only: these routes are not in
 * api/catalog.ts, so a key is refused before it gets here.
 */
export async function GET(event: RequestEvent) {
	return json({ keys: await listKeys(event.locals.user!.id) });
}

/** POST {name, expires: "30d"|"90d"|"1y"|"never"}. The answer is the only place the key appears. */
export async function POST(event: RequestEvent) {
	const user = event.locals.user!;
	const body = (await event.request.json().catch(() => null)) as Record<string, unknown> | null;
	const name = typeof body?.name === 'string' ? body.name.trim() : '';
	if (!name || name.length > MAX_KEY_NAME) {
		throw error(400, `Give the key a name of up to ${MAX_KEY_NAME} characters.`);
	}
	const expires = body?.expires ?? '90d';
	if (typeof expires !== 'string' || !Object.hasOwn(KEY_LIFETIMES, expires)) {
		throw error(400, `expires must be one of ${Object.keys(KEY_LIFETIMES).join(', ')}`);
	}

	const token = event.cookies.get(SESSION_COOKIE) ?? '';
	const made = await createKey(user.id, token, name, expires as KeyLifetime);
	if (!made.ok) {
		if (made.reason === 'signed-out') throw error(401, 'Sign in again.');
		throw error(409, `An account can have ${MAX_KEYS_PER_USER} keys. Delete one first.`);
	}
	await audit(user, 'api-key-create', `apikey:${made.info.id}`, {
		name,
		expiresAt: made.info.expiresAt
	});
	return json(
		{ key: made.key, info: made.info },
		{ status: 201, headers: { 'Cache-Control': 'no-store' } }
	);
}
