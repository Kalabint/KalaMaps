<!--
  Everything the device sends: a line each with the value now and a tick for "on the
  card". The order is set as the page opens, so that no line moves under the finger; a key
  that turns up later joins at the end.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { valueOrder, OWN_KEYS } from '$lib/utils/deviceCardRows';
	import { valueName } from '$lib/utils/values';

	let {
		chosen,
		common,
		reports,
		forAll,
		onforall,
		ontoggle
	}: {
		/** The keys this device's card shows. */
		chosen: string[];
		/** The keys of the list for all devices. */
		common: string[];
		/** Per key the device sends, its value as shown; '' when there is nothing to say now. */
		reports: ReadonlyMap<string, string>;
		forAll: boolean;
		onforall: (forAll: boolean) => void;
		ontoggle: (key: string) => void;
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
</script>

<label class="all">
	<input type="checkbox" checked={forAll} onchange={(e) => onforall(e.currentTarget.checked)} />
	For all devices
</label>
<ul>
	{#each order as key (key)}
		{@const on = chosen.includes(key)}
		{@const only = on && chosen.length === 1}
		<li
			data-value={key}
			title={only ? `${key}: the last value stays on, with none the card shows the default` : key}
		>
			<label>
				<span class="text">
					<span class="name">{valueName(key)}</span>
					<span class="value">
						{sends(key) ? (reports.get(key) ?? '') : 'not sent by this device'}
					</span>
				</span>
				<input
					type="checkbox"
					aria-label="{valueName(key)} on the card"
					checked={on}
					disabled={only}
					onchange={() => ontoggle(key)}
				/>
			</label>
		</li>
	{/each}
</ul>

<style>
	label {
		display: flex;
		align-items: center;
		gap: 12px;
		margin: 0;
		cursor: pointer;
	}
	input {
		flex: none;
		width: 20px;
		height: 20px;
	}
	.all {
		min-height: 32px;
		font-size: 14px;
		color: var(--km-text-strong);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		border-top: 1px solid var(--km-divider);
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
