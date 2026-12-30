<!-- A part of the device's form that folds under its heading. -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		title,
		open = false,
		children
	}: { title: string; open?: boolean; children: Snippet } = $props();
</script>

<details class="fp" {open}>
	<summary>{title}<span class="material-icons" aria-hidden="true">expand_more</span></summary>
	<div class="fp-body">{@render children()}</div>
</details>

<style>
	.fp {
		background: var(--km-surface);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
	}
	.fp + :global(.fp) {
		margin-top: 8px;
	}
	summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		min-height: 48px;
		padding: 0 16px;
		font-size: 15px;
		color: var(--km-text-strong);
		cursor: pointer;
		list-style: none;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	[open] > summary .material-icons {
		transform: rotate(180deg);
	}
	.fp-body {
		display: flex;
		flex-direction: column;
		gap: 16px;
		padding: 8px 16px 20px;
	}
</style>
