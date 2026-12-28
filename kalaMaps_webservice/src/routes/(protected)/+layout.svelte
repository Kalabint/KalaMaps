<script lang="ts">
	import { onMount } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { carryQuery, keepsFollow } from '$lib/utils/urlCarry';
	import { followDevice } from '$lib/stores/shared';
	import { cardOpen } from '$lib/stores/cardDismissed';
	import { isMobileSidebarOpen } from '$lib/stores/ui';
	import { installNotices } from '$lib/notices/install';
	import { clearNotice } from '$lib/notices/store';
	import { LOST_SUBMIT_NOTICE } from '$lib/utils/forms';
	import Banner from '$lib/notices/Banner.svelte';
	import ConfirmDialog from '$lib/confirm/ConfirmDialog.svelte';
	import { lazySheet } from '$lib/utils/lazySheet';
	import { pictureDrive } from '$lib/picture/open';
	import { shareTarget } from '$lib/share/open';
	import { placeSheet } from '$lib/stores/places';

	const DrivePictureSheet = lazySheet(
		pictureDrive,
		() => import('$lib/components/DrivePictureSheet.svelte')
	);
	const PlaceSheet = lazySheet(placeSheet, () => import('$lib/components/PlaceSheet.svelte'));
	const ShareSheet = lazySheet(shareTarget, () => import('$lib/components/ShareSheet.svelte'));

	// SvelteKit passes `data` to every layout; this one renders chrome only, so
	// the prop is intentionally not declared.

	// The live WS opens on the map page only — the other pages don't consume the
	// live feed, so an idle relay socket per tab is pointless.
	onMount(() => {
		installNotices();
	});

	// Another page starts with the device card closed; a change of the query alone
	// is the same page. Leaving the pages that follow a device ends the follow.
	// A link without a query to a page that reads `device` and the camera gets
	// them from here (urlCarry.ts): the menus link bare paths.
	beforeNavigate((nav) => {
		const to = nav.to?.url;
		if (!to || nav.willUnload || to.origin !== window.location.origin) return;
		if (nav.from?.url.pathname !== to.pathname) cardOpen.close();
		clearNotice(LOST_SUBMIT_NOTICE);
		if (!keepsFollow(to.pathname)) followDevice.set(null);
		if (nav.type === 'popstate' || to.search) return;
		const q = carryQuery(to.pathname, new URL(window.location.href));
		if (!q.size) return;
		nav.cancel();
		void goto(`${to.pathname}?${q}${to.hash}`);
	});
</script>

<div class="app-layout" class:panel-is-open={$isMobileSidebarOpen}>
	<Banner />
	<ConfirmDialog />
	<svelte:component this={$DrivePictureSheet} />
	<svelte:component this={$PlaceSheet} />
	<svelte:component this={$ShareSheet} />
	<slot />
</div>

<style>
	.app-layout {
		/* dvh: the visible viewport height; 100vh is the height with the browser
		   toolbars hidden. 100vh is the fallback. */
		height: 100vh;
		height: 100dvh;
		width: 100vw;
		position: relative;
		overflow: hidden; /* Prevents scrollbars from the layout itself */
	}

	/* The app never scrolls the page itself (.app-layout clips), so a scroll or
	   swipe that reaches the end of an inner list must not move the page: on a
	   phone that showed the browser's white canvas under the layout. Also turns
	   off pull-to-refresh. The dark root covers whatever still peeks through. */
	:global(html) {
		overscroll-behavior: none;
		background-color: var(--km-bg);
	}

	:global(body) {
		overscroll-behavior: none;
		margin: 0;
		font-family:
			-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Open Sans',
			'Helvetica Neue', sans-serif;
		background-color: var(--km-bg);
		color: var(--km-text);
	}
</style>
