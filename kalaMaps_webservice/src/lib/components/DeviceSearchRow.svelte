<!--
  The row above a device list: the tick for every device shown, the search and
  its icon. The map's device panel and the settings' device lists wear it.
-->
<script lang="ts">
	export let query = '';
	/** Without it the row has no tick. */
	export let ontoggle: (() => void) | null = null;
	export let checked = false;
	export let indeterminate = false;
	export let disabled = false;
	/** What the row says, for a list of something else than devices. */
	export let words = {
		search: 'Search devices',
		all: 'Tick or untick all devices shown',
		tick: 'Tick the devices shown',
		untick: 'Untick the devices shown'
	};
</script>

<div
	class="search-row bg-[color:var(--km-surface-sunk)] border-b border-[color:var(--km-line-faint)]"
>
	{#if ontoggle}
		<!-- the label takes no room of its own: a page may make it a larger target -->
		<label class="search-tick">
			<input
				type="checkbox"
				class="form-checkbox h-5 w-5 shrink-0 rounded"
				{checked}
				{indeterminate}
				{disabled}
				title={checked ? words.untick : words.tick}
				aria-label={words.all}
				on:change={ontoggle}
			/>
		</label>
	{/if}
	<input type="search" placeholder={words.search} bind:value={query} aria-label={words.search} />
	<span class="material-icons">search</span>
</div>

<style>
	.search-row {
		position: relative;
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 12px;
		height: 37px;
	}
	.search-tick {
		display: contents;
	}
	.search-row > .material-icons {
		font-size: 18px;
		color: var(--km-text-faint);
	}
	.search-row input[type='search'] {
		flex: 1 1 auto;
		min-width: 0;
		padding: 4px 6px;
		background: transparent;
		border: none;
		color: var(--km-text-strong);
		font-size: 13px;
		outline: none;
	}
</style>
