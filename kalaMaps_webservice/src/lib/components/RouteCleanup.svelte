<script lang="ts">
	import { afterNavigate, beforeNavigate } from '$app/navigation';
	import { cancelPendingUrlUpdate } from '$lib/utils/viewStateUrl';

	/**
	 * Optional callback fired after every navigation.
	 * Usage example:
	 *   <RouteCleanup onNavigate={(url) => console.log(url.pathname)} />
	 */
	export let onNavigate: (url: URL) => void = () => {};

	beforeNavigate(() => {
		cancelPendingUrlUpdate();
	});

	afterNavigate(({ to }) => {
		// Run caller-provided hook (`to` is null on external navigations)
		if (to) onNavigate(to.url);
	});
</script>

<!-- This component has no visible markup -->
