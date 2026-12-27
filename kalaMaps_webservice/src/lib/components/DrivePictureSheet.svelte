<!--
  A drive as a picture to send (openPicture): a large preview, format, ground and
  "Hide start and end", then Share and Save. Drawn here on a canvas at output
  size and only scaled for the preview; nothing is sent to a server. A modal
  <dialog>, so Esc and focus are the browser's; the phone's back button closes it
  through a history entry of its own. Mounted once in the protected layout.
-->
<script lang="ts">
	import { pushState } from '$app/navigation';
	import { untrack } from 'svelte';
	import { fetchDriveTrack } from '$lib/utils/tripReplayApi';
	import { tripHref } from '$lib/utils/urlState';
	import { FORMATS, GROUNDS, loadChoices, saveChoices } from '$lib/picture/choices';
	import { drawPicture, pictureInk } from '$lib/picture/draw';
	import { buildPicture, type PictureChoices, type PictureStats } from '$lib/picture/model';
	import { pictureDrive, type PictureDrive } from '$lib/picture/open';
	import { canShareFile, pictureFileName, saveFile, shareFile } from '$lib/picture/share';
	import type { PicturePoint } from '$lib/picture/track';

	interface Loaded {
		drive: PictureDrive;
		points: PicturePoint[];
		stats: PictureStats | null;
		logo: HTMLImageElement | null;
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

	async function load(d: PictureDrive, signal: AbortSignal): Promise<void> {
		try {
			const [track, res, logo] = await Promise.all([
				fetchDriveTrack(d.deviceId, d.serverId, d.from, d.to, signal),
				fetch(tripHref('/api/drives/stats', d), { signal, cache: 'no-store' }),
				loadLogo(),
				document.fonts?.ready
			]);
			if (!res.ok) throw new Error(`drive stats ${res.status}`);
			const { stats } = await res.json();
			if (!signal.aborted) loaded = { drive: d, points: track.positions, stats, logo };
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
			file = null;
			failed = false;
			empty = false;
		};
	});

	$effect(() => {
		const l = loaded;
		const c: PictureChoices = { ...choices };
		if (!l || !canvas) return;
		const model = buildPicture(l.points, l.stats, l.drive.from, c);
		canvas.width = model.width;
		canvas.height = model.height;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		const family = getComputedStyle(document.body).fontFamily;
		drawPicture(ctx, model, pictureInk(model), family, l.logo);
		empty = !model.runs.length;
		file = null;
		if (empty) return;
		let stale = false;
		canvas.toBlob((blob) => {
			if (blob && !stale)
				file = new File([blob], pictureFileName(l.drive.from, c.format), { type: 'image/png' });
		}, 'image/png');
		return () => (stale = true);
	});

	function choose(patch: Partial<PictureChoices>): void {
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
				<label>
					<input
						type="checkbox"
						checked={choices.hideEnds}
						onchange={(e) => choose({ hideEnds: e.currentTarget.checked })}
					/>
					Hide start and end
				</label>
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
	label {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 36px;
		padding: 0 16px;
		font-size: 14px;
		cursor: pointer;
	}
	input {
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
