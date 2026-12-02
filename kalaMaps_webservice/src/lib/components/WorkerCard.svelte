<script lang="ts">
	// Single responsibility: render one worker (a km_workers heartbeat row, or the derived
	// fuposta worker) as a status card. The dot/label colour by liveness (alive/dead),
	// except the fuposta worker also carries a 3-state data-lag `health` that takes
	// precedence. Styling is the global .wcard/.sdot/.wmeta from settings.css — this is
	// only ever mounted inside /settings, so no local <style> is needed. Words and the
	// detail rows come from workerDetail: technical keys carry the class `internal`.
	import { DATA_STATE, detailRows, runState } from '$lib/utils/workerDetail';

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
	// Status speaks ONE language across all cards: liveness. The data-lag axis
	// (fresh/behind/stale) renders as its own row below, never as the Status.
	$: label = runState(worker.alive);
	$: healthClass =
		worker.health === 'fresh' ? 'alive' : worker.health === 'behind' ? 'behind' : 'dead';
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
			<span class="v" class:alive={worker.alive} class:dead={!worker.alive}>{label}</span>
		</div>
		{#if worker.health}
			<div class="wmeta-row">
				<span class="k">Data</span>
				<span
					class="v"
					class:alive={healthClass === 'alive'}
					class:behind={healthClass === 'behind'}
					class:dead={healthClass === 'dead'}>{DATA_STATE[worker.health]}</span
				>
			</div>
		{/if}
		<div class="wmeta-row">
			<span class="k">Last seen</span><span class="v">{worker.ageS}s ago</span>
		</div>
		{#each detailRows(worker.detail) as r (r.key)}
			<div class="wmeta-row" class:internal={!r.label}>
				<span class="k"
					>{#if r.label}{r.label}
						<span class="ikey internal">{r.key}</span>{:else}{r.key}{/if}</span
				>
				<span class="v">{r.value}</span>
			</div>
		{/each}
	</div>
</div>
