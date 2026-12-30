<!-- How to zoom a chart that shows all of it. The parent places it. -->
<script lang="ts">
	/** A plain wheel scrolls here, so zooming takes Ctrl. */
	let { ctrl = false }: { ctrl?: boolean } = $props();
</script>

<span class="zoom-hint">
	<span class="wheel">{ctrl ? 'Ctrl + scroll' : 'Scroll'} to zoom</span>
	<span class="touch">Pinch to zoom</span>
</span>

<style>
	.zoom-hint {
		color: var(--km-text-faint-2);
		font-size: 11px;
		line-height: 14px;
		white-space: nowrap;
		user-select: none;
	}
	.touch {
		display: none;
	}
	@media (pointer: coarse) {
		.wheel {
			display: none;
		}
		.touch {
			display: inline;
		}
	}
</style>
