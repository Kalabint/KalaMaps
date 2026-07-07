<script lang="ts">
	import { onMount } from 'svelte';
	import { openTRCWebSocket } from '$lib/utils/live/traccar_ws';
	import { isMobileSidebarOpen } from '$lib/stores/ui';
	import { installNotices } from '$lib/notices/install';
	import Banner from '$lib/notices/Banner.svelte';

	/** @type {import('./$types').LayoutData} */
	export let data;

	onMount(() => {
		openTRCWebSocket();
		installNotices();
	});
</script>

<div class="app-layout" class:panel-is-open={$isMobileSidebarOpen}>
	<Banner />
	<slot />
</div>

<style>
	.app-layout {
		height: 100vh;
		width: 100vw;
		position: relative;
		overflow: hidden; /* Prevents scrollbars from the layout itself */
	}

	:global(body) {
		margin: 0;
		font-family:
			-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Open Sans',
			'Helvetica Neue', sans-serif;
		background-color: #333;
		color: #eee;
	}
</style>
