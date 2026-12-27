<!--
  Naming a place where it is met: name, icon and radius, the radius as a circle on
  a small map; a tap on that map moves the place. A modal <dialog> the phone's back
  button closes, mounted once in the protected layout (placeSheet opens it).
-->
<script lang="ts">
	import { pushState } from '$app/navigation';
	import { untrack } from 'svelte';
	import CircleMap from '$lib/components/CircleMap.svelte';
	import TellMe from '$lib/components/TellMe.svelte';
	import { placeSheet, removePlace, savePlace } from '$lib/stores/places';
	import {
		NAME_MAX,
		PLACE_ICONS,
		PLACE_WORDS,
		RADIUS_DEFAULT_M,
		RADIUS_MAX_M,
		RADIUS_MIN_M,
		type PlaceIcon
	} from '$lib/utils/places';

	let dialog: HTMLDialogElement | undefined = $state();
	let circleMap: CircleMap | undefined = $state();
	let name = $state('');
	/** The name is a word an icon put there, which the next icon may replace. */
	let filled = false;
	let icon = $state<PlaceIcon>('place');
	let radiusM = $state(RADIUS_DEFAULT_M);
	let at = $state({ lat: 0, lon: 0 });
	let busy = $state(false);
	let err = $state('');
	/** Delete takes a second tap. */
	let sure = $state(false);
	/** Whether the history holds the entry this sheet pushed. */
	let entry = false;

	const open = $derived($placeSheet);
	const edited = $derived(open?.place ?? null);

	$effect(() => {
		const o = open;
		if (!dialog) return;
		if (!o) {
			if (dialog.open) dialog.close();
			return;
		}
		untrack(() => {
			name = o.place?.name ?? '';
			filled = false;
			icon = o.place?.icon ?? 'place';
			radiusM = o.place?.radiusM ?? RADIUS_DEFAULT_M;
			at = o.place ? { lat: o.place.lat, lon: o.place.lon } : { lat: o.lat, lon: o.lon };
			err = '';
			sure = false;
		});
		if (!dialog.open) {
			dialog.showModal();
			untrack(() => pushState('', {}));
			entry = true;
		}
	});

	async function act(what: () => Promise<void>): Promise<void> {
		busy = true;
		err = '';
		try {
			await what();
			close();
		} catch (e) {
			err = e instanceof Error ? e.message : String(e);
		} finally {
			busy = false;
		}
	}

	/** A typed name is never touched. No focus moves, so no keyboard comes up. */
	function pick(key: PlaceIcon): void {
		icon = key;
		if (!filled && name.trim()) return;
		name = PLACE_WORDS[key];
		filled = name !== '';
		err = '';
	}

	function submit(e: SubmitEvent): void {
		e.preventDefault();
		if (!name.trim()) {
			err = 'Give the place a name.';
			return;
		}
		void act(() => savePlace(edited?.id ?? null, { name, icon, radiusM, ...at }));
	}

	function close(): void {
		placeSheet.set(null);
		if (entry) {
			entry = false;
			history.back();
		}
	}

	/** The back button took the entry: close without going back a second time. */
	function onPopState(): void {
		if (!entry) return;
		entry = false;
		placeSheet.set(null);
	}
</script>

<svelte:window onpopstate={onPopState} />

<dialog
	bind:this={dialog}
	class="km-place"
	aria-labelledby="km-place-title"
	oncancel={(e) => {
		e.preventDefault();
		close();
	}}
	onclick={(e) => {
		if (e.target === dialog) close();
	}}
>
	{#if open}
		<form onsubmit={submit}>
			<header>
				<h4 id="km-place-title">{edited ? 'Edit place' : 'Name this place'}</h4>
				<button type="button" class="x" aria-label="Close" onclick={close}>
					<span class="material-icons">close</span>
				</button>
			</header>
			<!-- First: on a phone it is in reach without scrolling, and a place opened for
			     a message needs one tap. -->
			{#if edited}<TellMe placeId={edited.id} />{/if}
			<input
				type="text"
				class="name"
				bind:value={name}
				oninput={() => (filled = false)}
				maxlength={NAME_MAX}
				placeholder="Name"
				aria-label="Name"
				autocomplete="off"
			/>
			<div class="km-bar" role="group" aria-label="Icon">
				{#each Object.entries(PLACE_ICONS) as [key, ligature] (key)}
					<button
						type="button"
						title={key}
						aria-label={key}
						aria-pressed={icon === key}
						onclick={() => pick(key as PlaceIcon)}
					>
						<span class="material-icons">{ligature}</span>
					</button>
				{/each}
			</div>
			<label class="radius">
				<span>Radius</span>
				<input
					type="range"
					min={RADIUS_MIN_M}
					max={RADIUS_MAX_M}
					step="10"
					bind:value={radiusM}
					onchange={() => circleMap?.frame()}
				/>
				<output>{radiusM} m</output>
			</label>
			<CircleMap bind:this={circleMap} {at} {radiusM} ontap={(p) => (at = p)} />
			<p class="hint">Tap the map to move the place.</p>
			{#if err}<p class="err" role="alert">{err}</p>{/if}
			<div class="actions">
				{#if edited}
					<button
						type="button"
						class="del"
						disabled={busy}
						onclick={() => (sure ? void act(() => removePlace(edited.id)) : (sure = true))}
						>{sure ? 'Really delete?' : 'Delete'}</button
					>
				{/if}
				<button type="submit" class="go" disabled={busy}>Save</button>
			</div>
		</form>
	{/if}
</dialog>

<style>
	.km-place {
		margin: auto auto 0;
		width: 100%;
		max-width: 420px;
		max-height: calc(100dvh - 24px);
		box-sizing: border-box;
		padding: 0;
		border: 1px solid var(--km-divider-soft);
		border-bottom: none;
		border-radius: 12px 12px 0 0;
		background: var(--km-surface-sunk);
		color: var(--km-text);
		box-shadow: 0 -6px 20px var(--km-shadow-45);
	}
	.km-place::backdrop {
		background: var(--km-backdrop);
	}
	@media (min-width: 700px) {
		.km-place {
			margin: auto;
			border-bottom: 1px solid var(--km-divider-soft);
			border-radius: 12px;
		}
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 8px 14px max(12px, env(safe-area-inset-bottom));
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	h4 {
		margin: 0;
		font-size: 15px;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	.x {
		display: flex;
		padding: 6px;
		background: none;
		border: none;
		color: var(--km-text-5);
		cursor: pointer;
	}
	.name {
		box-sizing: border-box;
		width: 100%;
		min-height: 40px;
		padding: 0 10px;
		background: var(--km-surface);
		border: 1px solid var(--km-border-strong);
		border-radius: 8px;
		color: var(--km-text);
		font: inherit;
		font-size: 16px;
	}
	.km-bar > button {
		flex: 1;
		min-height: 40px;
	}
	.radius {
		display: flex;
		align-items: center;
		gap: 10px;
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
	p {
		margin: -4px 0 0;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.err {
		color: var(--km-danger);
	}
	.actions {
		display: flex;
		gap: 8px;
	}
	.actions button {
		flex: 1;
		min-height: 44px;
		border: 1px solid var(--km-border-strong);
		border-radius: 8px;
		background: var(--km-surface-raised);
		color: var(--km-text);
		font: inherit;
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
	}
	.actions .go {
		background: var(--km-primary-strong);
		border-color: var(--km-primary-strong);
		color: var(--km-on-accent);
	}
	.actions .del {
		color: var(--km-danger);
	}
	.actions button:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
