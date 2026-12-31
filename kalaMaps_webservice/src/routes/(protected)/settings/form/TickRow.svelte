<!-- A tick of a settings form with its words, the whole line its target. -->
<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';
	import Tick from './Tick.svelte';

	let {
		label,
		title,
		checked = $bindable(false),
		...rest
	}: HTMLInputAttributes & { label: string } = $props();
</script>

<label class="tick" {title}>
	<Tick bind:checked {...rest} />{label}
</label>

<style>
	.tick {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 32px;
		margin: 0;
		font-size: 14px;
		color: var(--km-text-strong);
		cursor: pointer;
	}
</style>
