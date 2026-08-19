import type { SubmitFunction } from '@sveltejs/kit';

/**
 * Confirm gate for a `use:enhance` form.
 *
 * Never guard such a form with a separate `on:submit` handler that calls
 * `preventDefault()`. It does not work, and it fails silently in the destructive
 * direction — declining the confirm still deletes the record. Two reasons compound:
 *
 *  1. `enhance` registers its OWN submit listener, which calls
 *     `event.preventDefault()` itself and then starts the fetch without ever
 *     consulting `event.defaultPrevented`. Our preventing the default is therefore
 *     invisible to it.
 *  2. `preventDefault()` does not stop other listeners on the same element in any
 *     case — that needs `stopImmediatePropagation()`, and even then only if the
 *     guard happened to be registered first, which is an ordering detail no one
 *     should have to reason about.
 *
 * `enhance`'s own submit callback is the only supported cancellation point: it is
 * handed a `cancel()`. This keeps a guarded form to a single attribute:
 *
 *   <form method="POST" action="?/delete" use:enhance={confirmSubmit('Delete X?')}>
 *
 * `then` keeps a per-form callback, and runs only once the user has confirmed.
 * An eslint rule (no-restricted-syntax, see eslint.config.js) bans the broken
 * on:submit form so this cannot quietly come back.
 */
export function confirmSubmit(message: string, then?: SubmitFunction): SubmitFunction {
	return (input) => {
		if (!confirm(message)) {
			input.cancel();
			return;
		}
		return then?.(input);
	};
}
