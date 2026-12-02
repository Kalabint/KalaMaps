<script lang="ts">
	import './settings.css';
	import { page } from '$app/state';
	import { afterNavigate } from '$app/navigation';
	import { onMount } from 'svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import MenuSheet from '$lib/components/MenuSheet.svelte';
	import NavRail, { RAIL_MINI_W, RAIL_W, type NavRailGroup } from '$lib/components/NavRail.svelte';
	import { settingsMenuRequest } from '$lib/stores/ui';
	import type { SettingsNavGroup } from '$lib/settingsNav';

	export let data;

	// Desktop: the rail, collapsible to its icons as in statistics. Phone
	// (max-width 1023px, settings.css): the bottom bar, whose Settings item opens
	// the page list as a sheet (settingsMenuRequest).
	const MINI_KEY = 'km_settings_rail_mini';
	let mini = false;
	function toggleMini() {
		mini = !mini;
		localStorage.setItem(MINI_KEY, mini ? '1' : '0');
	}
	let menuOpen = false;
	function closeMenu() {
		menuOpen = false;
	}
	$: if ($settingsMenuRequest > 0) {
		menuOpen = !menuOpen;
		settingsMenuRequest.set(0);
	}
	// Covers navigations that bypass the list (browser back/forward).
	afterNavigate(closeMenu);

	// Which items appear is decided by the gater (server load, data.nav) — see
	// $lib/settingsNav. This component only RENDERS that list and fills in live
	// decorations: the per-service status dots and the dead-worker / disabled-user
	// badges. Worker telemetry is fetched CLIENT-SIDE so it never blocks navigation.
	interface SbWorker {
		name: string;
		alive: boolean;
		health?: 'fresh' | 'behind' | 'stale';
	}
	let workers: SbWorker[] = [];
	$: deadWorkers = workers.filter((w) => !w.alive).length;

	async function refreshWorkers() {
		try {
			const r = await fetch('/api/status/workers').then((res) => res.json());
			workers = r.workers ?? [];
		} catch {
			/* keep the last-known list on a transient error */
		}
	}
	onMount(() => {
		mini = localStorage.getItem(MINI_KEY) === '1';
		if (!data.isAdmin) return;
		refreshWorkers();
		const id = setInterval(refreshWorkers, 5000);
		return () => clearInterval(id);
	});

	function isActive(href: string): boolean {
		return page.url.pathname === href || page.url.pathname.startsWith(href + '/');
	}

	function workerDot(svc: string | undefined): 'alive' | 'behind' | 'dead' | 'unknown' {
		if (!svc) return 'unknown';
		// fuposta heartbeats as 'fuposta-ingestor'
		const w = workers.find((x) => x.name === svc || x.name.startsWith(svc + '-'));
		if (!w) return 'unknown';
		// fuposta carries a 3-state data-lag health; others use the binary heartbeat alive/dead
		if (w.health) return w.health === 'fresh' ? 'alive' : w.health === 'behind' ? 'behind' : 'dead';
		return w.alive ? 'alive' : 'dead';
	}

	function badgeCount(badge: string | undefined): number {
		if (badge === 'deadWorkers') return deadWorkers;
		if (badge === 'disabledUsers') return data.sidebar.disabledUsers;
		return 0;
	}

	// The gater's items with their live decorations; workers and deadWorkers are
	// arguments so the list follows them.
	function railGroups(nav: SettingsNavGroup[], ..._live: unknown[]): NavRailGroup[] {
		return nav.map((g) => ({
			label: g.label,
			icon: g.icon,
			items: g.items.map((it) => ({
				href: it.href,
				label: it.label,
				icon: it.icon,
				dot: it.icon ? undefined : workerDot(it.worker),
				badge: badgeCount(it.badge)
			}))
		}));
	}
	$: groups = railGroups(data.nav, workers, deadWorkers);
</script>

<div class="settings-shell" class:show-internals={data.showInternals}>
	<div class="settings-layout">
		<aside class="settings-rail" style:width="{mini ? RAIL_MINI_W : RAIL_W}px">
			<div class="settings-rail-body km-scroll">
				<NavRail title="Settings" {groups} active={isActive} {mini} onToggle={toggleMini} />
			</div>
			{#if !mini}<BottomMenu anchored />{/if}
		</aside>

		<main class="settings-main">
			<slot />
		</main>
	</div>
	<!-- Phone only (settings.css): the bottom bar and, above it, the page list. -->
	<div class="settings-phone-menu">
		{#if menuOpen}
			<MenuSheet onclose={closeMenu}>
				<NavRail title="Settings" {groups} active={isActive} head={false} onnavigate={closeMenu} />
			</MenuSheet>
		{/if}
		<BottomMenu anchored />
	</div>
</div>
