<!--
  Travel-time's controls, under its row in the Layers panel: the time budget
  and the state of the flood. The origin is a click on the map.
-->
<script lang="ts">
	import type { TravelTimeState } from '$lib/utils/travelTimeLayer';

	let { budget = $bindable(), view = null }: { budget: number; view?: TravelTimeState | null } =
		$props();
</script>

<div class="tt-controls">
	<label class="fld">
		<span>Time budget: <strong>{budget} min</strong></span>
		<input type="range" min="5" max="60" step="5" bind:value={budget} />
	</label>
	<!-- The hint and the flood's state share one place, so the rows below stay put. -->
	<div class="state">
		{#if view?.loading}
			<div class="status-row"><span class="spinner"></span><span>Computing…</span></div>
		{:else if view?.error}
			<div class="status-error">{view.error}</div>
		{:else if view?.stats}
			<div class="status-ok">
				<span>{view.stats.cellCount} cells</span>
				<span class="muted">{view.stats.elapsedMs} ms</span>
			</div>
		{/if}
		{#if !view?.origin}
			<span class="hint">Click anywhere on the map to calculate the reachable area.</span>
		{/if}
	</div>
</div>

<style>
	.tt-controls {
		display: flex;
		flex-direction: column;
		gap: 8px;
		color: var(--km-text-2);
		font-size: 12px;
	}
	.fld {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.fld > span {
		font-size: 11px;
		color: var(--km-text-muted);
	}
	.fld strong {
		color: var(--km-text);
	}
	.fld input[type='range'] {
		accent-color: var(--km-accent);
		cursor: pointer;
	}
	.state {
		min-height: 2lh;
	}
	.hint {
		color: var(--km-text-5);
	}
	.status-row {
		display: flex;
		align-items: center;
		gap: 8px;
		color: var(--km-text-5);
	}
	.spinner {
		display: inline-block;
		width: 12px;
		height: 12px;
		border: 2px solid var(--km-border-strong);
		border-top-color: var(--km-accent);
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	.status-ok {
		display: flex;
		gap: 10px;
		color: var(--km-text-3);
	}
	.muted {
		color: var(--km-text-faint-3);
	}
	.status-error {
		color: var(--km-danger);
	}
</style>
