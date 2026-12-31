<!--
  Everything the device sends: a line each with the value now and a tick for "on the
  card", searched and ticked as the map's device list is. The order is set as the page opens, so that no line moves under the finger; a key
  that turns up later joins at the end.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import DeviceSearchRow from '$lib/components/DeviceSearchRow.svelte';
	import Tick from '../../form/Tick.svelte';
	import { togglePositionItem, valueOrder, OWN_KEYS } from '$lib/utils/deviceCardRows';
	import { valueName } from '$lib/utils/values';

	let {
		chosen,
		common,
		reports,
		forAll,
		onforall,
		onchoose
	}: {
		/** The keys this device's card shows. */
		chosen: string[];
		/** The keys of the list for all devices. */
		common: string[];
		/** Per key the device sends, its value as shown; '' when there is nothing to say now. */
		reports: ReadonlyMap<string, string>;
		forAll: boolean;
		onforall: (forAll: boolean) => void;
		onchoose: (keys: string[]) => void;
	} = $props();

	const sent = () => new Set(reports.keys());
	const first = untrack(() => valueOrder(chosen, sent(), common));
	// The note is listed only where there is one.
	let order = $derived(
		[...new Set([...first, ...valueOrder(chosen, sent(), common)])].filter(
			(k) => k !== 'note' || reports.has(k)
		)
	);
	const sends = (key: string) => reports.has(key) || OWN_KEYS.includes(key);
	const valueOf = (key: string) =>
		sends(key) ? (reports.get(key) ?? '') : 'not sent by this device';

	let query = $state('');
	/** By name, raw key and value. */
	let shown = $derived.by(() => {
		const q = query.trim().toLowerCase();
		return order.filter((k) =>
			[valueName(k), k, valueOf(k)].some((s) => s.toLowerCase().includes(q))
		);
	});
	let ticked = $derived(shown.filter((k) => chosen.includes(k)).length);
	let allShown = $derived(shown.length > 0 && ticked === shown.length);

	/** Ticks every line shown, or unticks them all when they are; hidden ones keep theirs. */
	function toggleShown(): void {
		if (!allShown) return onchoose([...chosen, ...shown.filter((k) => !chosen.includes(k))]);
		const keep = chosen.filter((k) => !shown.includes(k));
		// With none listed the card would show the default.
		onchoose(keep.some((k) => order.includes(k)) ? keep : [...keep, shown[0]]);
	}
</script>

<label class="all">
	<Tick checked={forAll} onchange={(e) => onforall(e.currentTarget.checked)} />
	For all devices
</label>
<div class="list">
	<DeviceSearchRow
		bind:query
		checked={allShown}
		indeterminate={ticked > 0 && !allShown}
		disabled={shown.length === 0}
		ontoggle={toggleShown}
		words={{
			search: 'Search attributes',
			all: 'Tick or untick all attributes shown',
			tick: 'Tick the attributes shown',
			untick:
				'Untick the attributes shown; one stays ticked, as with none the card shows the default'
		}}
	/>
	<ul>
		{#each shown as key (key)}
			{@const on = chosen.includes(key)}
			{@const only = on && chosen.length === 1}
			<li
				data-value={key}
				title={only ? `${key}: the last value stays on, with none the card shows the default` : key}
			>
				<label>
					<Tick
						aria-label="{valueName(key)} on the card"
						checked={on}
						disabled={only}
						onchange={() => onchoose(togglePositionItem(chosen, key))}
					/>
					<span class="text">
						<span class="name">{valueName(key)}</span>
						<span class="value">{valueOf(key)}</span>
					</span>
				</label>
			</li>
		{:else}
			<li class="none">No attribute matches “{query.trim()}”.</li>
		{/each}
	</ul>
</div>

<style>
	label {
		display: flex;
		align-items: center;
		gap: 12px;
		margin: 0;
		cursor: pointer;
	}
	.all {
		min-height: 32px;
		padding-left: 13px;
		font-size: 14px;
		color: var(--km-text-strong);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.list {
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		overflow: hidden;
	}
	/* high enough for a finger, as over the settings' device lists */
	.list :global(.search-row) {
		height: 44px;
		gap: 12px;
	}
	.list :global(.search-row input[type='search']) {
		align-self: stretch;
	}
	li + li {
		border-top: 1px solid var(--km-divider);
	}
	li {
		padding: 0 12px;
	}
	.none {
		padding-block: 14px;
		font-size: 13px;
		color: var(--km-text-muted);
	}
	li label {
		min-height: 52px;
	}
	.text {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.name {
		font-size: 14px;
		color: var(--km-text-strong);
	}
	/* Two lines at most: an object is long. */
	.value {
		display: -webkit-box;
		min-height: 1.4em;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		font-size: 12px;
		line-height: 1.4;
		font-variant-numeric: tabular-nums;
		color: var(--km-text-muted);
	}
</style>
