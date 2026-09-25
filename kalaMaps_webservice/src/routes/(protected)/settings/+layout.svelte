<script lang="ts">
	import './settings.css';
	import { page } from '$app/state';
	import { afterNavigate } from '$app/navigation';
	import { onMount } from 'svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';

	export let data;

	// Mobile (≤1023px) drawer state — the sidebar markup below doubles as the
	// overlay drawer; settings.css switches presentation at the app breakpoint.
	let menuOpen = false;
	function closeMenu() {
		menuOpen = false;
	}
	// Safety net for navigations that bypass the nav items (browser back/forward):
	// the drawer must never stay open over a new page.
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
</script>

<div class="settings-shell">
	<div class="settings-layout">
		<header class="settings-mhead">
			<!-- Leading slot = navigation (drawer), Material convention and the
			     thumb-reachable corner; the map exit sits trailing as a labelled
			     destination icon rather than an ambiguous back arrow. -->
			<button
				class="ibtn"
				type="button"
				aria-label="Open settings menu"
				aria-expanded={menuOpen}
				on:click={() => (menuOpen = true)}
			>
				<span class="material-icons">menu</span>
			</button>
			<span class="title">Settings</span>
			<a class="ibtn" href="/map" title="Back to map"><span class="material-icons">map</span></a>
		</header>

		<button
			class="sb-backdrop"
			class:open={menuOpen}
			type="button"
			tabindex="-1"
			aria-label="Close settings menu"
			on:click={closeMenu}
		></button>

		<aside class="settings-sb" class:open={menuOpen}>
			<div class="sb-head">
				<a class="ibtn" href="/map" title="Back to map"><span class="material-icons">map</span></a>
				<span class="title">Settings</span>
			</div>
			<div class="sb-list">
				{#each data.nav as group (group.label ?? 'main')}
					<div class="sb-group">
						{#if group.label}
							<div class="sb-grouplabel">
								{#if group.icon}<span class="material-icons">{group.icon}</span>{/if}{group.label}
							</div>
						{/if}
						{#each group.items as item (item.href)}
							<a
								class="nav-item"
								href={item.href}
								class:active={isActive(item.href)}
								on:click={closeMenu}
							>
								{#if item.icon}
									<span class="material-icons">{item.icon}</span>
								{:else}
									<span class="navdot"><span class="sdot {workerDot(item.worker)}"></span></span>
								{/if}
								<span class="label">{item.label}</span>
								{#if item.badge && badgeCount(item.badge) > 0}
									<span class="badge dead">{badgeCount(item.badge)}</span>
								{/if}
							</a>
						{/each}
					</div>
				{/each}
			</div>
		</aside>

		<main class="settings-main">
			<slot />
		</main>
	</div>
	<!-- Mobile only — hidden ≥1024px via settings.css so desktop settings keeps the full-height frame (kit frames). -->
	<BottomMenu anchored />
</div>
