<!--
  A drive's start and end as places, on one line: the name, or the button that
  gives it one. Either opens the naming sheet.
-->
<script lang="ts">
	import { nameSpot, places } from '$lib/stores/places';
	import { PLACE_ICONS, placeAt, type Ends } from '$lib/utils/places';

	let { ends }: { ends: Ends } = $props();

	const chips = $derived(
		(
			[
				['start', ends.startLat, ends.startLon],
				['end', ends.endLat, ends.endLon]
			] as const
		).flatMap(([side, lat, lon]) =>
			lat == null || lon == null ? [] : [{ side, lat, lon, place: placeAt($places, lat, lon) }]
		)
	);
</script>

<div class="place-ends">
	{#each chips as c, i (c.side)}
		{#if i > 0}<span class="arrow" aria-hidden="true">→</span>{/if}
		<button
			type="button"
			class:named={c.place}
			title={c.place ? `Edit ${c.place.name}` : `Name the ${c.side}`}
			onclick={() => void nameSpot(c.lat, c.lon)}
		>
			<span class="material-icons">{c.place ? PLACE_ICONS[c.place.icon] : 'add_location_alt'}</span>
			<span class="txt">{c.place?.name ?? `Name ${c.side}`}</span>
		</button>
	{/each}
</div>

<style>
	.place-ends {
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 0 0 8px;
		min-width: 0;
	}
	button {
		display: flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
		min-height: 32px;
		padding: 2px 8px;
		background: none;
		border: 1px solid var(--km-line-soft);
		border-radius: 6px;
		color: var(--km-text-muted);
		font: inherit;
		font-size: 12px;
		cursor: pointer;
	}
	button.named {
		color: var(--km-text);
	}
	button:hover {
		border-color: var(--km-accent);
		color: var(--km-text-strong);
	}
	.material-icons {
		font-size: 15px;
		color: inherit;
	}
	.txt {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.arrow {
		color: var(--km-text-faint-2);
	}
</style>
