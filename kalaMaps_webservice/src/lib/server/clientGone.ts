import type { RequestEvent } from '@sveltejs/kit';
import type { IncomingMessage } from 'node:http';

/**
 * Aborts when the client's connection closes before the answer is sent. SvelteKit's
 * request.signal does not fire for a GET (its body has ended by then), and the
 * browser drops a cancelled fetch by closing the connection.
 */
export function clientGone(event: RequestEvent): { signal: AbortSignal; done: () => void } {
	const ctrl = new AbortController();
	const socket = (event.platform as { req?: IncomingMessage } | undefined)?.req?.socket;
	if (!socket) return { signal: ctrl.signal, done: () => {} };
	const onClose = () => ctrl.abort();
	socket.once('close', onClose);
	return { signal: ctrl.signal, done: () => socket.off('close', onClose) };
}
