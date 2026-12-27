import { json } from '@sveltejs/kit';
import { openApiDocument } from '$lib/server/api/openapi';

/** GET /api/openapi.json: for a session or an access key. */
export const GET = () => json(openApiDocument());
