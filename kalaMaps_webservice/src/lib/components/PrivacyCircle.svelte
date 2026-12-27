<!--
  The Privacy circle on Settings → Preferences (docs/design/sharing.md): set,
  moved and removed here. `save` stores the preference.
-->
<script lang="ts">
	import CircleMap from '$lib/components/CircleMap.svelte';
	import {
		CIRCLE_DEFAULT_M,
		CIRCLE_MAX_M,
		CIRCLE_MIN_M,
		type Circle
	} from '$lib/shared/shareRules';
	import { places } from '$lib/stores/places';

	let {
		circle,
		fallback,
		save
	}: {
		circle: Circle | null;
		/** The user's default map view. */
		fallback: { latitude: number; longitude: number };
		save: (patch: { privacyCircle: Circle | null }) => Promise<boolean>;
	} = $props();

	/** The circle being set; null while none is. */
	let draft = $state<Circle | null>(null);
	let circleMap: CircleMap | undefined = $state();

	/** Read with the section, so that it is there at the tap. */
	const home = $derived($places.find((p) => p.icon === 'home'));

	/** A new one opens at the user's home, else at their default map view. */
	function edit(): void {
		const at = home ?? { lat: fallback.latitude, lon: fallback.longitude };
		draft = circle ? { ...circle } : { lat: at.lat, lon: at.lon, radiusM: CIRCLE_DEFAULT_M };
	}

	async function store(value: Circle | null): Promise<void> {
		if (await save({ privacyCircle: value })) draft = null;
	}
</script>

<p class="what">Positions inside are left out of links, pictures and videos you share.</p>
{#if draft}
	<CircleMap
		bind:this={circleMap}
		at={draft}
		radiusM={draft.radiusM}
		ontap={(p) => (draft = { ...draft!, ...p })}
	/>
	<label class="radius">
		<span>Radius</span>
		<input
			type="range"
			min={CIRCLE_MIN_M}
			max={CIRCLE_MAX_M}
			step="50"
			bind:value={draft.radiusM}
			onchange={() => circleMap?.frame()}
		/>
		<output>{draft.radiusM} m</output>
	</label>
	<p class="hint">Its edge can be made out, so don't centre it on your door.</p>
	<div class="actions">
		<button type="button" class="btn btn-run" onclick={() => void store(draft)}>Save</button>
		<button type="button" class="btn btn-ghost" onclick={() => (draft = null)}>Cancel</button>
	</div>
{:else if circle}
	<div class="actions">
		<span>Radius {circle.radiusM} m</span>
		<button type="button" onclick={edit}>Change</button>
		<button type="button" class="del" onclick={() => void store(null)}>Remove</button>
	</div>
{:else}
	<div class="actions">
		<button type="button" onclick={edit}>Set</button>
	</div>
{/if}

<style>
	p {
		margin: 0 0 8px;
		font-size: 13px;
		color: var(--km-text-muted);
	}
	.radius {
		display: flex;
		align-items: center;
		gap: 10px;
		margin: 8px 0;
		font-size: 13px;
	}
	.radius input {
		flex: 1;
		accent-color: var(--km-primary);
	}
	output {
		min-width: 56px;
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		font-size: 13px;
	}
	/* The frame of the Places list's buttons, right above. */
	.actions button:not(.btn) {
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
	.actions button.del {
		color: var(--km-danger);
	}
</style>
