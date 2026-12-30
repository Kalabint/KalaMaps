<!--
  Passes' controls and list for the /map tool: the radius, the count line and
  the drive list with scroll-to-load and marks. The devices are the shared
  DevicePanel selection, shown by the host above this panel. `compact`: inside
  the Layers panel's own padding, so the rows do not bleed to the edge.
-->
<script lang="ts">
	import DriveRows from '$lib/components/insights/DriveRows.svelte';
	import LoadSentinel from '$lib/components/insights/LoadSentinel.svelte';
	import DeviceTag from '$lib/components/insights/DeviceTag.svelte';
	import { RADIUS_MAX_M, type PassesController } from './passes.svelte';

	let { ctrl, compact = false }: { ctrl: PassesController; compact?: boolean } = $props();
</script>

<div class="passes" class:compact>
	<div class="ctl">
		<label class="row">
			<span>Radius</span>
			<input type="number" min="1" max={RADIUS_MAX_M} step="1" bind:value={ctrl.radius} />
			<span>m (max {RADIUS_MAX_M})</span>
		</label>
	</div>

	<div class="result">
		{#if !ctrl.spot}
			<p class="hint">Click the map to list the drives that passed there.</p>
		{:else}
			<div class="sum">
				<span>
					{#if ctrl.loading && ctrl.passes.length === 0}Searching…{:else}{ctrl.total}
						{ctrl.total === 1 ? 'pass' : 'passes'} here{/if}
				</span>
				<button class="link" onclick={ctrl.clearSpot}>clear</button>
			</div>
			{#if ctrl.noScope}
				<p class="hint">Pick the devices to search in the device list above.</p>
			{/if}
			{#if ctrl.error}<p class="err">{ctrl.error}</p>{/if}
			{#if ctrl.unresolved}
				<p class="hint">
					{ctrl.unresolved}
					{ctrl.unresolved === 1 ? 'pass' : 'passes'} without a resolvable drive left out.
				</p>
			{/if}
			<div class="list">
				<DriveRows
					drives={ctrl.rows}
					isOpen={(r) => ctrl.chosen === r.key}
					onselect={ctrl.open}
					marks={ctrl.driveMarks}
				>
					{#snippet tag(r)}
						<DeviceTag name={ctrl.nameOf(r)} color={ctrl.colorOf(r)} />
					{/snippet}
				</DriveRows>
			</div>
			<LoadSentinel
				load={ctrl.loadMore}
				allowed={ctrl.passes.length < ctrl.total && !ctrl.loading && !ctrl.error}
				loading={ctrl.loading}
				err={null}
				label={ctrl.passes.length < ctrl.total ? 'Load more passes' : null}
			/>
		{/if}
	</div>
</div>

<style>
	.ctl {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border-top: 1px solid var(--km-border-field);
		font-size: 13px;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.ctl input[type='number'] {
		width: 64px;
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-border-loud);
		border-radius: 4px;
		color: var(--km-text-strong);
		padding: 2px 6px;
	}
	.result {
		padding: 0 0 14px;
		font-size: 13px;
	}
	.hint {
		color: var(--km-text-muted);
		margin: 8px 0;
		padding: 0 12px;
	}
	.err {
		padding: 0 12px;
		color: var(--km-danger);
	}
	.sum {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		margin: 6px 0;
		padding: 0 12px;
		font-weight: 600;
	}
	.link {
		background: none;
		border: none;
		color: var(--km-accent);
		cursor: pointer;
		font-weight: 400;
	}
	/* Rows reach the panel's edges (its 16px padding), their text stays on the 12px inset of the lines above. */
	.list {
		--drive-bleed: 28px;
		margin: 0 -16px;
		padding: 0 28px;
		container-type: inline-size;
	}
	/* Inside the Layers panel's row: its own inset, rows stay within it. */
	.compact .ctl {
		padding: 0 0 8px;
		border-top: none;
	}
	.compact .hint,
	.compact .err,
	.compact .sum {
		padding: 0;
	}
	.compact .list {
		--drive-bleed: 0px;
		margin: 0;
		padding: 0;
	}
</style>
