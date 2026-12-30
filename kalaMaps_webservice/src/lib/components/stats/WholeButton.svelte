<!-- Out of a zoomed chart, back to all of it. The parent places it. -->
<script lang="ts">
	let { label, onclick }: { label: string; onclick: () => void } = $props();
</script>

<button type="button" class="whole" {onclick}>
	<span class="material-icons" aria-hidden="true">zoom_out_map</span>{label}
</button>

<style>
	.whole {
		display: flex;
		align-items: center;
		gap: 4px;
		min-height: 28px;
		padding: 0 8px;
		background: var(--km-glass-tip);
		color: var(--km-text-strong);
		border: 1px solid var(--km-line-soft);
		border-radius: 4px;
		font-size: 12px;
		white-space: nowrap;
		cursor: pointer;
		pointer-events: auto;
	}
	.material-icons {
		font-size: 16px;
	}
	@media (pointer: coarse), (max-width: 1023px) {
		.whole {
			min-height: 44px;
			/* clear of the comment button at the screen's edge */
			margin-right: 48px;
		}
	}
</style>
