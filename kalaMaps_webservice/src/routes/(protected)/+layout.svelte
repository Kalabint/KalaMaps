<script lang="ts">
	import { onMount } from 'svelte';
	import { beforeNavigate, goto, invalidate } from '$app/navigation';
	import { browser } from '$app/environment';
	import { navigating } from '$app/stores';
	import { get } from 'svelte/store';
	import { dropDisabled, followDeviceList, takeList } from '$lib/utils/live/deviceList';
	import { setDeviceOrder } from '$lib/utils/deviceColor';
	import type { FrontendDevice } from './layout-helpers';
	import { carryQuery, keepsFollow } from '$lib/utils/urlCarry';
	import { commitViewState } from '$lib/stores/viewState';
	import { followDevice } from '$lib/stores/shared';
	import { cardOpen } from '$lib/stores/cardDismissed';
	import { isMobileSidebarOpen } from '$lib/stores/ui';
	import { installNotices } from '$lib/notices/install';
	import { clearNotice } from '$lib/notices/store';
	import { LOST_SUBMIT_NOTICE } from '$lib/utils/forms';
	import Banner from '$lib/notices/Banner.svelte';
	import ConfirmDialog from '$lib/confirm/ConfirmDialog.svelte';
	import { lazySheet } from '$lib/utils/lazySheet';
	import { shareTarget } from '$lib/share/open';
	import { placeSheet } from '$lib/stores/places';

	const PlaceSheet = lazySheet(placeSheet, () => import('$lib/components/PlaceSheet.svelte'));
	const ShareSheet = lazySheet(shareTarget, () => import('$lib/components/ShareSheet.svelte'));

	export let data: {
		authorizedDevices?: FrontendDevice[];
		everyDevice?: FrontendDevice[];
		devicesRead?: boolean;
		user?: { prefs?: { hideDisabledDevices: boolean } };
	};

	// The colours follow every device, hidden ones too: hiding one changes no other's.
	$: setDeviceOrder(
		(data.everyDevice ?? []).map((d) => ({ serverId: d.serverId, deviceId: d.id }))
	);

	// Here and not on a page: every protected page follows the device list.
	$: if (browser && data.devicesRead)
		takeList(
			data.authorizedDevices ?? [],
			(data.everyDevice ?? []).filter((d) => d.hidden)
		);

	// On the turn of the pref, wherever it was ticked: a link may name a disabled device
	// while it is on.
	let hiding: boolean | undefined;
	$: if (browser) takeHiding(!!data.user?.prefs?.hideDisabledDevices);
	function takeHiding(on: boolean): void {
		if (on && hiding === false) dropDisabled(data.authorizedDevices ?? []);
		hiding = on;
	}

	// The live WS opens on the map page only — the other pages don't consume the
	// live feed, so an idle relay socket per tab is pointless.
	onMount(() => {
		installNotices();
		return followDeviceList({
			held: () => data.everyDevice ?? [],
			reload: () => invalidate('app:devices'),
			busy: () => document.readyState !== 'complete' || get(navigating) !== null
		});
	});

	// Another page starts with the device card closed; a change of the query alone
	// is the same page. Leaving the pages that follow a device ends the follow.
	// A link to a page that reads the camera gets it from here, as it is at the
	// press, and a link without a query the device too (urlCarry.ts).
	beforeNavigate((nav) => {
		const to = nav.to?.url;
		if (!to || nav.willUnload || to.origin !== window.location.origin) return;
		if (nav.from?.url.pathname !== to.pathname) cardOpen.close();
		clearNotice(LOST_SUBMIT_NOTICE);
		if (!keepsFollow(to.pathname)) followDevice.set(null);
		if (nav.type === 'popstate') return;
		commitViewState();
		const q = carryQuery(to, new URL(window.location.href));
		if (!q) return;
		nav.cancel();
		void goto(`${to.pathname}?${q}${to.hash}`);
	});
</script>

<div class="app-layout" class:panel-is-open={$isMobileSidebarOpen}>
	<Banner />
	<ConfirmDialog />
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
