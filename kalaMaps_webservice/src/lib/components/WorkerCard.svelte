<script lang="ts">
	// Single responsibility: render one worker (a km_workers heartbeat row, or the derived
	// fuposta worker) as a status card. The dot/label colour by liveness (alive/dead),
	// except the fuposta worker also carries a 3-state data-lag `health` that takes
	// precedence. Styling is the global .wcard/.sdot/.wmeta from settings.css — this is
	// only ever mounted inside /settings, so no local <style> is needed.
	export let worker: {
		name: string;
		version: string;
		ageS: number;
		alive: boolean;
		health?: 'fresh' | 'behind' | 'stale';
		detail: Record<string, unknown>;
	};

	$: dot = worker.health
		? worker.health === 'fresh'
			? 'alive'
			: worker.health === 'behind'
				? 'behind'
				: 'dead'
		: worker.alive
			? 'alive'
			: 'dead';
	$: label = worker.health ?? (worker.alive ? 'alive' : 'dead');
</script>

<div class="wcard" class:dead={dot === 'dead'}>
	<div class="wcard-top">
		<span
			class="sdot"
			class:alive={dot === 'alive'}
			class:behind={dot === 'behind'}
			class:dead={dot === 'dead'}
		></span>
		<span class="wname">{worker.name}</span>
		<span class="ver">{worker.version}</span>
	</div>
	<div class="wmeta">
		<div class="wmeta-row">
			<span class="k">Status</span>
			<span
				class="v"
				class:alive={dot === 'alive'}
				class:behind={dot === 'behind'}
				class:dead={dot === 'dead'}>{label}</span
			>
		</div>
		<div class="wmeta-row">
			<span class="k">Last seen</span><span class="v">{worker.ageS}s ago</span>
		</div>
		{#each Object.entries(worker.detail) as [k, v] (k)}
			<div class="wmeta-row"><span class="k">{k}</span><span class="v">{v}</span></div>
		{/each}
	</div>
</div>
