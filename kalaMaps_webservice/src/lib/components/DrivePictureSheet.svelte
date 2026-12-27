<!--
  A drive as a picture to send (openPicture): a large preview, format, ground and
  switches for what it carries, then Share and Save. Drawn here on a canvas at output
  size and only scaled for the preview. Only "Place names" and "Map" ask another
  server (lib/picture/places, basemap). A modal
  <dialog>, so Esc and focus are the browser's; the phone's back button closes it
  through a history entry of its own. Mounted once in the protected layout.
-->
<script lang="ts">
	import { pushState } from '$app/navigation';
	import { untrack } from 'svelte';
	import { fetchDriveTrack } from '$lib/utils/tripReplayApi';
	import { tripHref } from '$lib/utils/urlState';
	import { FORMATS, GROUNDS, SWITCHES, loadChoices, saveChoices } from '$lib/picture/choices';
	import { drawPicture, pictureInk } from '$lib/picture/draw';
	import { buildPicture, type PictureChoices, type PictureStats } from '$lib/picture/model';
	import { renderBasemap, type BasemapRequest } from '$lib/picture/basemap';
	import { pictureDrive, type PictureDrive } from '$lib/picture/open';
	import { lookupPlaces } from '$lib/picture/places';
	import { loadPlaces } from '$lib/stores/places';
	import { placeAt } from '$lib/utils/places';
	import { canShareFile, pictureFileName, saveFile, shareFile } from '$lib/picture/share';
	import { pictureEnds, type PicturePoint } from '$lib/picture/track';

	interface Loaded {
		drive: PictureDrive;
		points: PicturePoint[];
		stats: PictureStats | null;
		logo: HTMLImageElement | null;
		/** As the device lists name it; null when it cannot be read. */
		device: string | null;
	}

	let dialog: HTMLDialogElement | undefined = $state();
	let canvas: HTMLCanvasElement | undefined = $state();
	let loaded = $state.raw<Loaded | null>(null);
	let failed = $state(false);
	let choices = $state<PictureChoices>(loadChoices());
	/** The picture as drawn, ready before the tap: a share must start inside it. */
	let file = $state.raw<File | null>(null);
	let empty = $state(false);
	/** Whether the history holds the entry this sheet pushed. */
	let entry = false;

	const drive = $derived($pictureDrive);
	const shareable = $derived(!!file && canShareFile(file));

	async function loadLogo(): Promise<HTMLImageElement | null> {
		const img = new Image();
		img.src = '/images/logo.svg?v=4';
		try {
			await img.decode();
			return img;
		} catch {
			return null;
		}
	}

	async function deviceName(d: PictureDrive, signal: AbortSignal): Promise<string | null> {
		try {
			const res = await fetch('/api/devices', { signal });
			const list: { serverId: string; id: number; name?: string }[] = res.ok
				? await res.json()
				: [];
			return list.find((x) => x.serverId === d.serverId && x.id === d.deviceId)?.name ?? null;
		} catch {
			return null;
		}
	}

	async function load(d: PictureDrive, signal: AbortSignal): Promise<void> {
		try {
			const [track, res, logo, device] = await Promise.all([
				fetchDriveTrack(d.deviceId, d.serverId, d.from, d.to, signal),
				fetch(tripHref('/api/drives/stats', d), { signal, cache: 'no-store' }),
				loadLogo(),
				deviceName(d, signal),
				document.fonts?.ready
			]);
			if (!res.ok) throw new Error(`drive stats ${res.status}`);
			const { stats } = await res.json();
			if (!signal.aborted) loaded = { drive: d, points: track.positions, stats, logo, device };
		} catch {
			if (!signal.aborted) failed = true;
		}
	}

	$effect(() => {
		const d = drive;
		if (!dialog) return;
		if (!d) {
			if (dialog.open) dialog.close();
			return;
		}
		if (!dialog.open) {
			dialog.showModal();
			// Untracked: the router's own state must not run this again.
			untrack(() => pushState('', {}));
			entry = true;
		}
		const ctl = new AbortController();
		void load(d, ctl.signal);
		return () => {
			ctl.abort();
			loaded = null;
			found = null;
			base = null;
			file = null;
			failed = false;
			empty = false;
		};
	});

	// The places are those of the drawn line's ends, so they follow "Hide start and
	// end". An answer counts only for the ends it was asked for.
	const hidden = $derived(choices.hideEnds);
	const wantPlaces = $derived(choices.placeNames);
	const ends = $derived(loaded ? pictureEnds(loaded.points, hidden) : null);
	const endsKey = $derived(JSON.stringify(ends));
	let found = $state.raw<{ key: string; names: [string, string] | null } | null>(null);
	const answered = $derived(found?.key === endsKey ? found : null);
	const looking = $derived(wantPlaces && !!ends && !answered);
	const model = $derived.by(() => {
		if (!loaded) return null;
		const places = choices.placeNames ? (answered?.names ?? null) : null;
		const names = { device: loaded.device, places };
		return buildPicture(loaded.points, loaded.stats, loaded.drive.from, choices, names);
	});

	// The map is drawn for one camera, ground and labelling. It waits for the place
	// names, whose lines move the camera.
	const wanted: BasemapRequest | null = $derived(
		choices.map && model?.view && !looking
			? {
					view: model.view,
					width: model.width,
					height: model.height,
					ground: model.ground,
					placeNames: choices.placeNames
				}
			: null
	);
	const mapKey = $derived(wanted && JSON.stringify(wanted));
	let base = $state.raw<{ key: string; image: HTMLCanvasElement | null } | null>(null);
	const drawnMap = $derived(base && base.key === mapKey ? base : null);
	const mapping = $derived(!!mapKey && !drawnMap);

	$effect(() => {
		const key = mapKey;
		if (!key || untrack(() => base?.key) === key) return;
		const ctl = new AbortController();
		void renderBasemap(JSON.parse(key), ctl.signal).then((image) => {
			if (!ctl.signal.aborted) base = { key, image };
		});
		return () => ctl.abort();
	});

	const note = $derived(
		!loaded
			? ''
			: looking
				? 'Looking up place names…'
				: mapping
					? 'Drawing the map…'
					: drawnMap && !drawnMap.image
						? 'No map available.'
						: wantPlaces && !answered?.names
							? 'No place names found.'
							: choices.deviceName && !loaded.device
								? 'No device name found.'
								: ''
	);

	$effect(() => {
		const asked = ends;
		const key = endsKey;
		if (!wantPlaces || !asked) return;
		// The user's own names are of where the drive began and ended, hidden ends or
		// not: a name gives no position away. The map's names fill in the rest.
		const drawn = untrack(() => loaded);
		const whole = drawn && pictureEnds(drawn.points, false);
		const ctl = new AbortController();
		void (async () => {
			const mine = (await loadPlaces()) ?? [];
			const own = whole?.map((e) => placeAt(mine, e.lat, e.lng)?.name);
			const names = await lookupPlaces(asked, ctl.signal, own);
			if (!ctl.signal.aborted) found = { key, names };
		})();
		return () => ctl.abort();
	});

	$effect(() => {
		const l = loaded;
		const m = model;
		const c: PictureChoices = { ...choices };
		const places = c.placeNames ? (answered?.names ?? null) : null;
		const map = drawnMap?.image ?? null;
		const wait = looking || mapping;
		if (!l || !m || !canvas) return;
		canvas.width = m.width;
		canvas.height = m.height;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		const family = getComputedStyle(document.body).fontFamily;
		drawPicture(ctx, m, pictureInk(m), family, l.logo, map);
		empty = !m.runs.length;
		file = null;
		// Not to be saved while a line or the map is still on its way.
		if (empty || wait) return;
		const named = [(c.deviceName && l.device) || '', ...new Set(places ?? [])];
		let stale = false;
		canvas.toBlob((blob) => {
			if (blob && !stale)
				file = new File([blob], pictureFileName(l.drive.from, c.format, named), {
					type: 'image/png'
				});
		}, 'image/png');
		return () => (stale = true);
	});

	function choose(patch: Partial<PictureChoices>): void {
		// Switching the places on again asks again after no answer.
		if (patch.placeNames && !found?.names) found = null;
		if (patch.map && !base?.image) base = null;
		choices = { ...choices, ...patch };
		saveChoices(choices);
	}

	function close(): void {
		pictureDrive.set(null);
		if (entry) {
			entry = false;
			history.back();
		}
	}

	/** The back button took the entry: close without going back a second time. */
	function onPopState(): void {
		if (!entry) return;
		entry = false;
		pictureDrive.set(null);
	}
</script>

<svelte:window onpopstate={onPopState} />

<dialog
	bind:this={dialog}
	class="km-picture"
	aria-labelledby="km-picture-title"
	oncancel={(e) => {
		e.preventDefault();
		close();
	}}
	onclick={(e) => {
		if (e.target === dialog) close();
	}}
>
	{#if drive}
		<div class="sheet">
			<header>
				<h4 id="km-picture-title">Picture</h4>
				<button type="button" class="x" aria-label="Close" onclick={close}>
					<span class="material-icons">close</span>
				</button>
			</header>

			<div class="preview">
				<canvas
					bind:this={canvas}
					class:sticker={choices.format === 'sticker'}
					hidden={!loaded || empty}
					aria-label="Preview of the picture"
				></canvas>
				{#if failed}
					<p role="alert">The drive could not be loaded.</p>
				{:else if !loaded}
					<p>Loading…</p>
				{:else if empty}
					<p>This drive has no track to draw.</p>
				{/if}
				<!-- Over the preview's foot, so it never moves the choices. -->
				<p class="note" role="status" hidden={!note}>{note}</p>
			</div>

			<div class="controls">
				<div class="km-bar" role="group" aria-label="Format">
					{#each FORMATS as [value, label] (value)}
						<button
							type="button"
							aria-pressed={choices.format === value}
							onclick={() => choose({ format: value })}>{label}</button
						>
					{/each}
				</div>
				<div class="km-bar" role="group" aria-label="Ground">
					{#each GROUNDS as [value, label] (value)}
						<!-- A sticker has no ground. -->
						<button
							type="button"
							disabled={choices.format === 'sticker'}
							aria-pressed={choices.format !== 'sticker' && choices.ground === value}
							onclick={() => choose({ ground: value })}>{label}</button
						>
					{/each}
				</div>
				<div class="switches">
					{#each SWITCHES as [key, label] (key)}
						<label>
							<input
								type="checkbox"
								checked={choices[key] && !(key === 'map' && choices.format === 'sticker')}
								disabled={key === 'map' && choices.format === 'sticker'}
								onchange={(e) => choose({ [key]: e.currentTarget.checked })}
							/>
							{label}
						</label>
					{/each}
				</div>
				<div class="actions">
					{#if shareable}
						<button type="button" class="go" onclick={() => file && shareFile(file)}>
							<span class="material-icons">share</span>Share
						</button>
					{/if}
					<button
						type="button"
						class:go={!shareable}
						disabled={!file}
						onclick={() => file && saveFile(file)}
					>
						<span class="material-icons">download</span>Save
					</button>
				</div>
			</div>
		</div>
	{/if}
</dialog>

<style>
	.km-picture {
		/* A sheet from the foot on a phone; centred where there is width. */
		margin: auto auto 0;
		width: 100%;
		max-width: 560px;
		height: calc(100dvh - 24px);
		max-height: none;
		box-sizing: border-box;
		padding: 0;
		border: 1px solid var(--km-divider-soft);
		border-bottom: none;
		border-radius: 12px 12px 0 0;
		background: var(--km-surface-sunk);
		color: var(--km-text);
		box-shadow: 0 -6px 20px var(--km-shadow-45);
	}
	.km-picture::backdrop {
		background: var(--km-backdrop);
	}
	.sheet {
		display: grid;
		grid-template-rows: auto minmax(0, 1fr) auto;
		grid-template-columns: minmax(0, 1fr);
		height: 100%;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 8px 8px 8px 16px;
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
	.preview {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 0;
		padding: 0 16px 10px;
	}
	canvas {
		max-width: 100%;
		max-height: 100%;
		border-radius: 6px;
		box-shadow: 0 2px 12px var(--km-shadow-45);
	}
	/* Checks behind the sticker: what shows them is see-through in the file. */
	canvas.sticker {
		background: repeating-conic-gradient(
				var(--km-picture-check) 0 25%,
				var(--km-picture-check-2) 0 50%
			)
			0 0 / 20px 20px;
	}
	p {
		color: var(--km-text-muted);
		font-size: 13px;
	}
	.controls {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-bottom: max(12px, env(safe-area-inset-bottom));
	}
	.km-bar > button {
		min-height: 40px;
		font-size: 13px;
	}
	.km-bar > button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.note {
		position: absolute;
		bottom: 14px;
		margin: 0;
		padding: 4px 10px;
		border-radius: 6px;
		background: var(--km-glass);
		color: var(--km-text);
		font-size: 12px;
	}
	.switches {
		display: grid;
		grid-template-columns: 1fr 1fr;
		column-gap: 8px;
		padding: 0 16px;
	}
	label {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 38px;
		font-size: 13px;
		cursor: pointer;
	}
	label:has(:disabled) {
		color: var(--km-text-5);
		cursor: default;
	}
	input {
		flex: none;
		width: 18px;
		height: 18px;
		accent-color: var(--km-primary);
	}
	.actions {
		display: flex;
		gap: 8px;
		padding: 0 16px;
	}
	.actions button {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		min-height: 46px;
		border: 1px solid var(--km-border-strong);
		border-radius: 8px;
		background: var(--km-surface-raised);
		color: var(--km-text);
		font: inherit;
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
	}
	.actions button.go {
		background: var(--km-primary-strong);
		border-color: var(--km-primary-strong);
		color: var(--km-on-accent);
	}
	.actions button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.actions .material-icons {
		font-size: 18px;
	}
	/* Preview beside the choices: a desktop, and a phone on its side. */
	@media (min-width: 700px) {
		.km-picture {
			margin: auto;
			max-width: min(900px, calc(100vw - 24px));
			height: min(760px, calc(100dvh - 16px));
			border-bottom: 1px solid var(--km-divider-soft);
			border-radius: 12px;
		}
		.sheet {
			grid-template-rows: auto minmax(0, 1fr);
			grid-template-columns: minmax(0, 1fr) 300px;
		}
		header {
			grid-column: 1 / -1;
		}
		.preview {
			padding-bottom: 16px;
		}
		.controls {
			justify-content: center;
			overflow-y: auto;
		}
	}
</style>
