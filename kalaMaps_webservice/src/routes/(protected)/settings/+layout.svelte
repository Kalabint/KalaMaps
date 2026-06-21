<script lang="ts">
	import './settings.css';
	import { page } from '$app/state';

	export let data;

	// The optional sidecar is gated by MOBISTA_ENABLED (server-side); the flag rides in on the
	// sidebar load so the list hides its entry while the sidecar is undeployed.
	const ALL_SERVICES = ['loader', 'pruner', 'fuposta', 'mobista'] as const;
	$: services = ALL_SERVICES.filter((s) => s !== 'mobista' || data.sidebar.mobistaEnabled);

	function isActive(href: string): boolean {
		return page.url.pathname === href || page.url.pathname.startsWith(href + '/');
	}

	function workerDot(svc: string): 'alive' | 'behind' | 'dead' | 'unknown' {
		// fuposta heartbeats as 'fuposta-ingestor' per contract
		const w = data.sidebar.workers.find(
			(w: { name: string }) => w.name === svc || w.name.startsWith(svc + '-')
		);
		if (!w) return 'unknown';
		// a derived worker (fuposta from h3 freshness) carries a 3-state health;
		// otherwise fall back to the binary heartbeat alive/dead
		if (w.health) return w.health === 'fresh' ? 'alive' : w.health === 'behind' ? 'behind' : 'dead';
		return w.alive ? 'alive' : 'dead';
	}
</script>

<div class="settings-shell">
	<div class="settings-layout">
		<aside class="settings-sb">
			<div class="sb-head">
				<a class="ibtn" href="/map" title="Back to map"
					><span class="material-icons">arrow_back</span></a
				>
				<span class="title">Settings</span>
			</div>
			<div class="sb-list">
				<div class="sb-group">
					<!-- Preferences (client map prefs) joins here once that page exists -->
					<a class="nav-item" href="/settings/devices" class:active={isActive('/settings/devices')}>
						<span class="material-icons">dns</span><span class="label">Devices</span>
					</a>
					<!-- System is read-only-visible to everyone (status only; the settings editor
					     inside it is admin-gated on the page). Connections/Users/Services stay admin. -->
					<a class="nav-item" href="/settings/system" class:active={isActive('/settings/system')}>
						<span class="material-icons">dvr</span><span class="label">System</span>
						{#if data.sidebar.deadWorkers > 0}<span class="badge dead"
								>{data.sidebar.deadWorkers}</span
							>{/if}
					</a>
					{#if page.data.user?.isAdmin}
						<a class="nav-item" href="/settings/users" class:active={isActive('/settings/users')}>
							<span class="material-icons">group</span><span class="label">Users</span>
							{#if data.sidebar.disabledUsers > 0}<span class="badge dead"
									>{data.sidebar.disabledUsers}</span
								>{/if}
						</a>
					{/if}
				</div>
				{#if page.data.user?.isAdmin}
					<div class="sb-group">
						<div class="sb-grouplabel"><span class="material-icons">lock</span>Control Plane</div>
						<a
							class="nav-item"
							href="/settings/connections"
							class:active={isActive('/settings/connections')}
						>
							<span class="material-icons">hub</span><span class="label">Connections</span>
						</a>
					</div>
					<div class="sb-group">
						<div class="sb-grouplabel"><span class="material-icons">storage</span>Services</div>
						{#each services as svc (svc)}
							<a
								class="nav-item"
								href="/settings/services/{svc}"
								class:active={isActive(`/settings/services/${svc}`)}
							>
								<span class="navdot"><span class="sdot {workerDot(svc)}"></span></span>
								<span class="label">{svc.charAt(0).toUpperCase() + svc.slice(1)}</span>
							</a>
						{/each}
					</div>
				{/if}
			</div>
		</aside>

		<main class="settings-main">
			<slot />
		</main>
	</div>
	<!-- Bottom menu deferred to the mobile-styling pass; settings stays full-height on desktop (kit frames). Re-add <BottomMenu anchored /> here. -->
</div>
