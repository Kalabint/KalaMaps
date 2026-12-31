<!-- What a link's page shows, one switch each: for a link being made (ShareSheet)
     and for one that exists (ShareEdit). -->
<script lang="ts">
	import { ageText } from '$lib/share/labels';
	import { places } from '$lib/stores/places';
	import type { ShareChange } from '$lib/shared/shareRequest';

	let {
		name,
		placeNames,
		speed,
		last,
		lastFix,
		to,
		way,
		placeId,
		placesLabel = 'Names of my places',
		change
	}: {
		name: boolean;
		placeNames: boolean;
		speed: boolean;
		/** null = not offered. */
		last: boolean | null;
		lastFix: number | null;
		to: number | null;
		/** choose: one of the asker's places. off: another's, only to be switched off. */
		way: 'choose' | 'off' | null;
		/** The place switching the way on picks, when it is still there. */
		placeId: number | null;
		placesLabel?: string;
		change: (c: ShareChange) => void;
	} = $props();

	/** A destination that is gone shows as none. */
	const chosen = $derived(
		way === 'choose' ? ($places.find((p) => p.id === to)?.id ?? null) : way === 'off' ? to : null
	);

	/** Switching on keeps the place the list then shows, as if it had been picked. */
	function setWay(on: boolean): void {
		const place = $places.find((p) => p.id === placeId) ?? $places[0];
		change({ to: on ? (place?.id ?? null) : null });
	}
</script>

{#snippet toggle(label: string, on: boolean, set: (v: boolean) => void, disabled = false)}
	<label class="switch">
		<span>{label}</span>
		<input
			type="checkbox"
			role="switch"
			checked={on}
			{disabled}
			onchange={(e) => set(e.currentTarget.checked)}
		/>
	</label>
{/snippet}

<fieldset>
	<legend>The page shows</legend>
	{@render toggle('Device name', name, (v) => change({ name: v }))}
	{@render toggle(placesLabel, placeNames, (v) => change({ places: v }))}
	{@render toggle('Speed', speed, (v) => change({ speed: v }))}
	{#if last !== null}
		{@render toggle(
			`Last known position${lastFix === null ? '' : `, ${ageText(Date.now() - lastFix)}`}`,
			last,
			(v) => change({ last: v })
		)}
	{/if}
	{#if way}
		{@render toggle(
			'Way ahead and arrival',
			chosen !== null,
			setWay,
			way === 'choose' ? !$places.length : chosen === null
		)}
		{#if way === 'choose' && chosen !== null}
			<label class="switch">
				<span>Arrival at</span>
				<select value={chosen} onchange={(e) => change({ to: Number(e.currentTarget.value) })}>
					{#each $places as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
				</select>
			</label>
		{:else if way === 'choose' && !$places.length}
			<p class="hint">Name a place first to show the way there.</p>
		{/if}
	{/if}
</fieldset>

<style>
	fieldset {
		margin: 0;
		padding: 0;
		border: 0;
		border-top: 1px solid var(--km-divider);
	}
	legend {
		padding: 0 8px 0 0;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.switch {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 44px;
		font-size: 14px;
		cursor: pointer;
	}
	.switch input {
		appearance: none;
		position: relative;
		flex: none;
		width: 40px;
		height: 22px;
		margin: 0;
		border-radius: 11px;
		border: 1px solid var(--km-border-strong);
		background: var(--km-surface-raised);
		cursor: pointer;
	}
	.switch input::after {
		content: '';
		position: absolute;
		top: 2px;
		left: 2px;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: var(--km-text-muted);
		transition: left 0.12s;
	}
	.switch input:checked {
		background: var(--km-accent);
		border-color: var(--km-accent);
	}
	.switch input:checked::after {
		left: 20px;
		background: var(--km-on-accent);
	}
	.switch input:disabled {
		opacity: 0.4;
		cursor: default;
	}
	select {
		box-sizing: border-box;
		max-width: 60%;
		min-height: 44px;
		padding: 0 10px;
		background: var(--km-surface);
		border: 1px solid var(--km-border-strong);
		border-radius: 8px;
		color: var(--km-text);
		font: inherit;
		font-size: 14px;
	}
	.hint {
		margin: -4px 0 0;
		font-size: 12px;
		color: var(--km-text-muted);
	}
</style>
