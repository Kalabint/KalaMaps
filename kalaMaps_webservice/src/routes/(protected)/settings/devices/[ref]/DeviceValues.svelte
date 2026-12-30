<!--
  Everything the device sends: name, value now and whether the card shows it, with the
  card's rows as they will be. The order is set as the page opens, so that no line moves
  under the finger; a key that turns up later joins at the end.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import {
		togglePositionItem,
		valueOrder,
		OWN_KEYS,
		type CardRow
	} from '$lib/utils/deviceCardRows';
	import { valueName } from '$lib/utils/values';

	let {
		chosen,
		common,
		reports,
		rows,
		own,
		isDefault,
		onchoose,
		onscope,
		ondefault
	}: {
		/** The keys this device's card shows. */
		chosen: string[];
		/** The keys of "All devices". */
		common: string[];
		/** Per key the device sends, its value as shown; '' when there is nothing to say now. */
		reports: ReadonlyMap<string, string>;
		/** The card's rows as they are. */
		rows: CardRow[];
		/** The device has a list of its own. */
		own: boolean;
		isDefault: boolean;
		onchoose: (keys: string[]) => void;
		onscope: (own: boolean) => void;
		ondefault: () => void;
	} = $props();

	const sent = () => new Set(reports.keys());
	const first = untrack(() => valueOrder(chosen, sent(), common));
	let order = $derived([...new Set([...first, ...valueOrder(chosen, sent(), common)])]);
	const sends = (key: string) => reports.has(key) || OWN_KEYS.includes(key);
</script>

<div class="blk" data-testid="device-values">
	<div class="blk-head">
		<div class="lhs"><h4>Values</h4></div>
	</div>
	<div class="dv-scope">
		<div class="seg" role="radiogroup" aria-label="Values on the card, for">
			<button
				type="button"
				role="radio"
				class:on={!own}
				aria-checked={!own}
				onclick={() => onscope(false)}>All devices</button
			>
			<button
				type="button"
				role="radio"
				class:on={own}
				aria-checked={own}
				onclick={() => onscope(true)}>This device</button
			>
		</div>
		{#if !own && !isDefault}
			<button type="button" class="btn btn-ghost" onclick={ondefault}>Default</button>
		{/if}
	</div>

	{#if rows.length}
		<table class="dv-card" aria-label="The card">
			<tbody>
				{#each rows as r (r.slot)}
					<tr>
						<th scope="row">{r.label}</th>
						<td>{r.value}{r.age ? ` (${r.age})` : ''}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}

	<table class="dtable dv-list">
		<thead>
			<tr><th>Name</th><th>Value now</th><th class="dv-on">On the card</th></tr>
		</thead>
		<tbody>
			{#each order as key (key)}
				{@const on = chosen.includes(key)}
				{@const only = on && chosen.length === 1}
				<tr data-value={key} class:dv-unsent={!sends(key)}>
					<td>
						{valueName(key)}
						<div class="dv-key">{key}</div>
					</td>
					<td class="dv-value">
						<div>{sends(key) ? (reports.get(key) ?? '') : 'not sent by this device'}</div>
					</td>
					<td class="dv-on">
						<label
							class="toggle"
							class:dis={only}
							title={only ? 'The last value stays on: with none, the card shows the default' : null}
						>
							<input
								type="checkbox"
								aria-label="{valueName(key)} on the card"
								checked={on}
								disabled={only}
								onchange={() => onchoose(togglePositionItem(chosen, key))}
							/>
							<span class="track"></span><span class="thumb"></span>
						</label>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>

<style>
	.dv-scope {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-bottom: 8px;
		/* One height with and without "Default": no line below it moves. */
		min-height: 34px;
	}
	.dv-card {
		width: 100%;
		max-width: 360px;
		margin-bottom: 12px;
		table-layout: fixed;
		border-collapse: collapse;
		background: var(--km-surface);
		border: 1px solid var(--km-border);
		font-size: 13px;
	}
	.dv-card th,
	.dv-card td {
		padding: 4px 12px;
		overflow: hidden;
		text-align: left;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.dv-card th {
		width: 9em;
		font-weight: 400;
		color: var(--km-text-muted);
	}
	.dv-list {
		width: 100%;
		table-layout: fixed;
	}
	.dv-list th:first-child {
		width: 36%;
	}
	/* The switch and its cell's padding. */
	.dv-list th.dv-on {
		width: 64px;
	}
	.dv-list th,
	.dv-list td {
		padding-inline: 10px;
	}
	.dv-list td {
		overflow-wrap: anywhere;
	}
	/* Two lines at most, as high as the name with its key: an object is long. */
	.dv-value div {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		font-variant-numeric: tabular-nums;
	}
	.dv-key {
		font-size: 11px;
		color: var(--km-text-muted);
	}
	.dv-unsent td {
		color: var(--km-text-muted);
	}
</style>
