import { json, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { storageUse } from '$lib/server/storage/storageUse';

// Admin-only: table names and sizes of the whole database, and the database's disk.
export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	return json(await storageUse());
}
