<!--
  The frame of a settings list (devices, users): the demo line and the map's search row
  over whatever lists them.
-->
<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import DemoData from '$lib/components/DemoData.svelte';
	import DeviceSearchRow from '$lib/components/DeviceSearchRow.svelte';

	export let query = '';
	/** Without devices there is nothing to search. */
	export let search = true;
	/** The tick for every device shown; without it the search row has none. */
	export let ontoggle: (() => void) | null = null;
	export let checked = false;
	export let indeterminate = false;
	export let disabled = false;
	/** What the search row says, for a list of something else than devices. */
	export let words: ComponentProps<typeof DeviceSearchRow>['words'] = undefined;
	/** The line about the demo data, which is of devices. */
	export let demo = true;
	/** The demo data was added or removed, or more of it is in. */
	export let onchange: () => void = () => {};
</script>

<div class="dev-frame page-list">
	{#if demo}
		<DemoData kind="line" {onchange} />
	{/if}
	{#if search}
		<DeviceSearchRow bind:query {checked} {indeterminate} {disabled} {ontoggle} {words} />
	{/if}
	<slot />
</div>

<style>
	.dev-frame {
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		overflow: hidden;
	}
	.dev-frame :global(.dtable) {
		border: 0;
		border-radius: 0;
	}
	/* high enough for a finger; its 12 px side padding is the rows' as well */
	.dev-frame :global(.search-row) {
		height: 44px;
		gap: 12px;
	}
	.dev-frame :global(.search-row input[type='search']) {
		align-self: stretch;
	}
	/* the label around the box is the target and takes no room of its own */
	.dev-frame :global(.search-tick) {
		display: flex;
		flex: none;
		margin: -5px;
		padding: 5px;
		cursor: pointer;
	}
	@media (width < 1024px) {
		.dev-frame :global(.search-row) {
			height: 48px;
		}
		.dev-frame :global(.search-tick) {
			margin: -12px;
			padding: 12px;
		}
	}
</style>
