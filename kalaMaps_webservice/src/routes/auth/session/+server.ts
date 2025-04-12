// TEMPORARY DEBUGGING VERSION
import { json, type RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';

export const GET = async (event: RequestEvent) => {
    logger.debug('[API /auth/session] DEBUG HANDLER - Returning fixed valid response.');
    // Always return a valid-looking response for testing purposes
    return json({
        valid: true,
        user: { id: 999, name: 'Debug User' },
        devices: [1, 2, 3]
    });
}; 