<!-- The user's places: open one to rename, move or resize it; delete from the row. -->
<script lang="ts">
	import { placeSheet, places, removePlace } from '$lib/stores/places';
	import { PLACE_ICONS, type NamedPlace } from '$lib/utils/places';

	/** The row whose Delete was tapped once. */
	let sure = $state<number | null>(null);
	let err = $state('');

	const edit = (p: NamedPlace) => placeSheet.set({ lat: p.lat, lon: p.lon, place: p });

	async function del(id: number): Promise<void> {
		if (sure !== id) {
			sure = id;
			return;
		}
		err = '';
		try {
			await removePlace(id);
		} catch (e) {
			err = e instanceof Error ? e.message : String(e);
		}
		sure = null;
	}
</script>

<ul>
	{#each $places as p (p.id)}
		<li>
			<span class="material-icons">{PLACE_ICONS[p.icon]}</span>
			<span class="name">{p.name}</span>
			<span class="r">{p.radiusM} m</span>
			<button type="button" onclick={() => edit(p)}>Edit</button>
			<button type="button" class="del" onclick={() => void del(p.id)}
				>{sure === p.id ? 'Sure?' : 'Delete'}</button
			>
		</li>
	{:else}
		<li class="none">No places yet. Name one from a drive, the map or a device's card.</li>
	{/each}
</ul>
{#if err}<p role="alert">{err}</p>{/if}

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 0;
		border-bottom: 1px solid var(--km-divider-soft);
		font-size: 13px;
	}
	li:last-child {
		border-bottom: none;
	}
	.name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.r,
	.none {
		color: var(--km-text-muted);
		font-size: 12px;
	}
	button {
		min-height: 32px;
		padding: 2px 10px;
		background: none;
		border: 1px solid var(--km-line-soft);
		border-radius: 6px;
		color: var(--km-text);
		font: inherit;
		font-size: 12px;
		cursor: pointer;
	}
	.del,
	p {
		color: var(--km-danger);
	}
</style>
