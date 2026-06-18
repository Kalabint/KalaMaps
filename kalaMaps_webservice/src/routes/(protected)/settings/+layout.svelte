<script lang="ts">
	import './settings.css';
	import { page } from '$app/state';

	export let data;

	const SERVICES = ['loader', 'pruner', 'fuposta', 'mobista'] as const;

	function isActive(href: string): boolean {
		return page.url.pathname === href || page.url.pathname.startsWith(href + '/');
	}

	function workerDot(svc: string): 'alive' | 'dead' | 'unknown' {
		// fuposta heartbeats as 'fuposta-ingestor' per contract
		const w = data.sidebar.workers.find(
			(w: { name: string }) => w.name === svc || w.name.startsWith(svc + '-')
		);
		return w ? (w.alive ? 'alive' : 'dead') : 'unknown';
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
						<a class="nav-item" href="/settings/jobs" class:active={isActive('/settings/jobs')}>
							<span class="material-icons">playlist_play</span><span class="label">Jobs</span>
							{#if data.sidebar.runningJobs > 0}<span class="badge run"
									>{data.sidebar.runningJobs}</span
								>{/if}
						</a>
						<a class="nav-item" href="/settings/system" class:active={isActive('/settings/system')}>
							<span class="material-icons">dvr</span><span class="label">System</span>
							{#if data.sidebar.deadWorkers > 0}<span class="badge dead"
									>{data.sidebar.deadWorkers}</span
								>{/if}
						</a>
					</div>
					<div class="sb-group">
						<div class="sb-grouplabel"><span class="material-icons">storage</span>Services</div>
						{#each SERVICES as svc (svc)}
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
