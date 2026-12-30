import { mount, unmount } from 'svelte';

/**
 * Puts the way back into the app into `target`; returns how to take it out again.
 * Imperative and imported on demand: a guest's page has no markup, style or request of it.
 */
export function showBackLink(target: HTMLElement): () => void {
	let gone = false;
	let remove = () => {};
	import('./BackLink.svelte')
		.then(({ default: BackLink }) => {
			if (gone) return;
			const link = mount(BackLink, { target });
			remove = () => void unmount(link);
		})
		// The page works without it.
		.catch(() => {});
	return () => {
		gone = true;
		remove();
	};
}
