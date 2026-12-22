import type { HandleClientError } from '@sveltejs/kit';
import { isConnectionLost } from '$lib/utils/connectionLost';

// Marks a lost connection for +error.svelte. Returning nothing keeps SvelteKit's
// own error object, and logging is what its default hook does.
export const handleError: HandleClientError = ({ error, message }) => {
	console.error(error);
	if (isConnectionLost(error)) return { message, connectionLost: true };
};
