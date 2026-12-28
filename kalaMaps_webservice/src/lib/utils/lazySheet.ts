/**
 * A sheet of the protected layout, fetched when it is first asked for: a page
 * that opens none of them loads none of their code. It mounts with its store
 * already set and opens on that.
 */
import { readable, type Readable } from 'svelte/store';
import { startReconnect } from './reconnect';

export function lazySheet<C>(
	wanted: Readable<unknown>,
	load: () => Promise<{ default: C }>,
	lost: () => unknown = () => startReconnect(location.href)
): Readable<C | null> {
	let asked = false;
	return readable<C | null>(null, (set) =>
		wanted.subscribe((value) => {
			if (!value || asked) return;
			asked = true;
			// A failed import() stays failed for the life of the document.
			load().then((module) => set(module.default), lost);
		})
	);
}
