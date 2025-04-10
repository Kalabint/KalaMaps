import type { Handle } from '@sveltejs/kit';
import { logger } from '$lib/logger';

/**
 * Basic hook. Authentication/Authorization for specific route groups
 * should be handled by layout.server.ts files within those groups.
 */
export const handle: Handle = async ({ event, resolve }) => {
  const reqId = Math.random().toString(36).substring(2, 8);
  logger.debug(`HOOK START [${reqId}]`, { path: event.url.pathname });

  // Hooks are good for:
  // - Logging all requests
  // - Setting up global context (if any)
  // - Handling themes, language, etc.
  // - Very basic, universal checks (e.g., blocking IPs)

  // We remove the session verification logic from here.
  // It will be handled by the (protected)/+layout.server.ts

  logger.debug(`HOOK END [${reqId}]`, { path: event.url.pathname });
  // Pass the request down the chain to layouts and endpoints/pages
  const response = await resolve(event);
  return response;
}; 