<!--
  A drive (openPicture) or a review of a month or year (openReviewPicture) as a
  picture to send, a drive also as a short video or a GPX file: a large preview, format,
  ground and switches for what it carries, then Share and Save. Pictures are drawn here
  on a canvas at output size and only scaled for the preview; the video is recorded from
  that canvas. Only "Place names" and "Map" ask another server (lib/picture/places,
  basemap). A modal <dialog>, so Esc and focus are the browser's; the phone's back button
  closes it through a history entry of its own. Mounted once in the protected layout.
-->
<script lang="ts">
	import { pushState } from '$app/navigation';
	import { untrack } from 'svelte';
	import { fetchDriveTrack } from '$lib/utils/tripReplayApi';
	import { tripHref } from '$lib/utils/urlState';
	import {
		FORMATS,
		GPX_SWITCHES,
		GROUNDS,
		KINDS,
		REVIEW_SWITCHES,
		SWITCHES,
		loadChoices,
		saveChoices
	} from '$lib/picture/choices';
	import { drawPicture, pictureInk } from '$lib/picture/draw';
	import { frameCanvas, pictureFilm } from '$lib/picture/film';
	import { containerOf, recordableType, recordVideo } from '$lib/picture/record';
	import { timelineOf } from '$lib/picture/timeline';
	import {
		buildPicture,
		buildReview,
		type PictureChoices,
		type PictureStats
	} from '$lib/picture/model';
	import { renderBasemap, type BasemapRequest } from '$lib/picture/basemap';
	import { pictureDrive, type PictureDrive, type PictureReview } from '$lib/picture/open';
	import { MOSTLY_TRIM, boundsOf, namedSpots, reachesFurther } from '$lib/picture/reviewTrack';
	import { lookupPlaces } from '$lib/picture/places';
	import { loadPlaces } from '$lib/stores/places';
	import { placeAt } from '$lib/utils/places';
	import {
		canShareFile,
		gpxFileName,
		pictureFileName,
		reviewFileName,
		saveFile,
		shareFile
	} from '$lib/picture/share';
	import { pictureEnds, splitRuns, type PicturePoint } from '$lib/picture/track';

	type Loaded = {
		logo: HTMLImageElement | null;
		/** As the device lists name it; null when it cannot be read. */
		device: string | null;
	} & (
		| { drive: PictureDrive; points: PicturePoint[]; stats: PictureStats | null; review?: never }
		| { review: PictureReview }
	);

	let dialog: HTMLDialogElement | undefined = $state();
	let canvas: HTMLCanvasElement | undefined = $state();
	let loaded = $state.raw<Loaded | null>(null);
	let failed = $state(false);
	let choices = $state<PictureChoices>(loadChoices());
	/** The picture as drawn, ready before the tap: a share must start inside it. */
	let file = $state.raw<File | null>(null);
	let empty = $state(false);
	/** null where the browser records no video: the choice is not shown then. */
	const videoMime = recordableType();
	/** The share of the video recorded so far. */
	let progress = $state(0);
	let videoFailed = $state(false);
	/** Recording needs a visible page; going away is remembered until a video is done. */
	let visible = $state(document.visibilityState !== 'hidden');
	let interrupted = $state(false);
	let retries = 0;
	let attempt = $state(0);
	/** Whether the history holds the entry this sheet pushed. */
	let entry = false;

	const subject = $derived($pictureDrive);
	/** Only a drive is more than a picture. */
	const drive = $derived(subject && !('review' in subject) ? subject : null);
	const kinds = KINDS.filter(([k]) => k !== 'video' || videoMime);
	const kind = $derived(
		drive && kinds.some(([k]) => k === choices.kind) ? choices.kind : 'picture'
	);
	const video = $derived(kind === 'video');
	const gpx = $derived(kind === 'gpx');
	/** A video cannot be see-through on every phone: no sticker, the choice kept for pictures. */
	const format = $derived(
		gpx || (video && choices.format === 'sticker') ? 'story' : choices.format
	);
	/** What is drawn. Beside a GPX file, the line art that says which drive it is. */
	const drawing = $derived<PictureChoices>({
		...choices,
		format,
		...(gpx && { placeNames: false, coordinates: false, map: false })
	});

	const gpxUrl = $derived(
		gpx && drive
			? `${tripHref('/api/drives/export', drive)}&times=${+choices.times}&speed=${+choices.speed}&height=${+choices.height}&name=${+choices.deviceName}&other=${+choices.other}`
			: null
	);
	/** The server's answer for `url`; no blob where it failed. */
	let read = $state.raw<{ url: string; blob: Blob | null; positions: number } | null>(null);
	const got = $derived(read && read.url === gpxUrl ? read : null);
	/** Ready before the tap, as the picture is. */
	const gpxFile = $derived.by(() => {
		if (!got?.blob || !got.positions || !loaded || loaded.review) return null;
		const named = [(choices.deviceName && loaded.device) || ''];
		return new File([got.blob], gpxFileName(loaded.drive.from, named), { type: got.blob.type });
	});
	const ready = $derived(gpx ? gpxFile : file);
	const shareable = $derived(!!ready && canShareFile(ready));

	$effect(() => {
		const url = gpxUrl;
		if (!url) return;
		const ctl = new AbortController();
		void (async () => {
			try {
				const res = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
				if (!res.ok) throw new Error(`drive export ${res.status}`);
				const text = await res.text();
				const blob = new Blob([text], { type: 'application/gpx+xml' });
				const positions = text.split('<trkpt ').length - 1;
				if (!ctl.signal.aborted) read = { url, blob, positions };
			} catch {
				if (!ctl.signal.aborted) read = { url, blob: null, positions: 0 };
			}
		})();
		return () => {
			ctl.abort();
			read = null;
		};
	});

	const fileSize = (bytes: number) =>
		bytes < 100_000
			? `${Math.max(1, Math.round(bytes / 1000))} kB`
			: `${(bytes / 1e6).toFixed(1)} MB`;

	const gpxNote = $derived(
		!got
			? 'Reading positions…'
			: !got.blob
				? 'The GPX file could not be made.'
				: !got.positions
					? 'No positions stored.'
					: `${got.positions.toLocaleString('en-GB')} ${got.positions === 1 ? 'position' : 'positions'}, ${fileSize(got.blob.size)}`
	);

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

	async function deviceName(
		d: { serverId: string; deviceId: number },
		signal: AbortSignal
	): Promise<string | null> {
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

	async function load(d: PictureDrive | PictureReview, signal: AbortSignal): Promise<void> {
		try {
			if ('review' in d) {
				// The page has read everything already.
				const [logo, device] = await Promise.all([
					loadLogo(),
					deviceName(d, signal),
					document.fonts?.ready
				]);
				if (!signal.aborted) loaded = { review: d, logo, device };
				return;
			}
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
		const d = subject;
		if (!dialog) return;
		if (!d) {
			if (dialog.open) dialog.close();
			return;
		}
		if (!dialog.open) {
			dialog.showModal();
			// Not on the choice of kind, where a focus ring reads as the one chosen.
			dialog.querySelector<HTMLElement>('.x')?.focus();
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
			interrupted = false;
			videoFailed = false;
			retries = 0;
		};
	});

	// An answer counts only for the ends it was asked for.
	const wantPlaces = $derived(drawing.placeNames);
	/** A review's ways as they are drawn, and what the line art is fitted to. */
	const review = $derived.by(() => {
		const r = loaded?.review;
		if (!r) return null;
		const everywhere = boundsOf(r.ways);
		const mostly = boundsOf(r.ways, MOSTLY_TRIM);
		const further = !!mostly && !!everywhere && reachesFurther(mostly, everywhere);
		const bounds = r.all || !further ? everywhere : mostly;
		return { data: r.review, ways: r.ways, bounds };
	});
	const ends = $derived(
		!loaded
			? null
			: review
				? namedSpots(review.ways, review.data.usualPlace)
				: !loaded.review
					? pictureEnds(loaded.points)
					: null
	);
	const endsKey = $derived(JSON.stringify(ends));
	let found = $state.raw<{ key: string; names: [string, string] | null } | null>(null);
	const answered = $derived(found?.key === endsKey ? found : null);
	const looking = $derived(wantPlaces && !!ends && !answered);
	const model = $derived.by(() => {
		if (!loaded) return null;
		const places = drawing.placeNames ? (answered?.names ?? null) : null;
		if (review) {
			const said = places
				? places[0] === places[1]
					? `Around ${places[0]}`
					: `From ${places[0]} as far as ${places[1]}`
				: null;
			return buildReview(review, drawing, { device: loaded.device, places: said });
		}
		if (loaded.review) return null;
		const names = { device: loaded.device, places };
		return buildPicture(loaded.points, loaded.stats, loaded.drive.from, drawing, names);
	});

	// The map is drawn for one camera, ground and labelling. It waits for the place
	// names, whose lines move the camera.
	const wanted: BasemapRequest | null = $derived(
		drawing.map && model?.view && !looking
			? {
					view: model.view,
					width: model.width,
					height: model.height,
					ground: model.ground,
					placeNames: drawing.placeNames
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
			: gpx
				? gpxNote
				: looking
					? 'Looking up place names…'
					: mapping
						? 'Drawing the map…'
						: drawnMap && !drawnMap.image
							? 'No map available.'
							: videoFailed
								? 'The video could not be made.'
								: video && !file && !empty
									? `${interrupted ? 'Keep this page open. Started over. ' : ''}Making the video… ${Math.round(progress * 100)} %`
									: wantPlaces && !answered?.names
										? 'No place names found.'
										: choices.deviceName && !loaded.device
											? 'No device name found.'
											: ''
	);

	/** The finished video, to play in the sheet. */
	let videoUrl = $state<string | null>(null);
	$effect(() => {
		if (!file?.type.startsWith('video/')) return;
		const url = URL.createObjectURL(file);
		videoUrl = url;
		return () => {
			URL.revokeObjectURL(url);
			videoUrl = null;
		};
	});

	$effect(() => {
		const asked = ends;
		const key = endsKey;
		if (!wantPlaces || !asked) return;
		// The user's own names are of where the drive began and ended, or of a
		// review's usual place and far end. The map's names fill in the rest.
		const usual = untrack(() => loaded)?.review?.review.usualPlace;
		const spots = usual ? [{ lat: usual[1], lng: usual[0] }, asked[1]] : asked;
		const ctl = new AbortController();
		void (async () => {
			const mine = (await loadPlaces()) ?? [];
			const own = spots.map((e) => placeAt(mine, e.lat, e.lng)?.name);
			const names = await lookupPlaces(asked, ctl.signal, own);
			if (!ctl.signal.aborted) found = { key, names };
		})();
		return () => ctl.abort();
	});

	$effect(() => {
		const l = loaded;
		const m = model;
		const c = drawing;
		const places = c.placeNames ? (answered?.names ?? null) : null;
		const map = drawnMap?.image ?? null;
		const wait = looking || mapping;
		const period = review?.data.period;
		const shown = visible;
		void attempt;
		if (!l || !m || !canvas) return;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		const mime = video ? videoMime : null;
		if (mime) frameCanvas(canvas, m);
		else {
			canvas.width = m.width;
			canvas.height = m.height;
		}
		const family = getComputedStyle(document.body).fontFamily;
		const ink = pictureInk(m);
		drawPicture(ctx, m, ink, family, l.logo, map);
		empty = m.web ? !m.figures.length : !m.runs.length;
		file = null;
		progress = 0;
		videoFailed = false;
		// Not to be saved while a line or the map is still on its way. A GPX file is not drawn.
		if (empty || wait || gpx) return;
		const named = [(c.deviceName && l.device) || '', ...new Set(places ?? [])];
		const nameOf = (extension?: string) =>
			l.review
				? reviewFileName(period!, c.format, named)
				: pictureFileName(l.drive.from, c.format, named, extension);

		if (mime && !l.review) {
			if (!shown) return;
			const timeline = timelineOf(splitRuns(l.points));
			const paint = pictureFilm(m, timeline, ink, family, l.logo, map);
			const ctl = new AbortController();
			const { type, extension } = containerOf(mime);
			recordVideo(
				canvas,
				(s) => paint(ctx, s),
				mime,
				ctl.signal,
				(share) => (progress = share)
			).then(
				(blob) => {
					if (ctl.signal.aborted) return;
					if (blob?.size) {
						file = new File([blob], nameOf(extension), { type });
						interrupted = false;
						retries = 0;
					} else if (document.visibilityState !== 'hidden') {
						// A stall while in sight: a few more goes, not for ever.
						if (retries++ < 2) attempt++;
						else videoFailed = true;
					}
				},
				() => {
					if (!ctl.signal.aborted) videoFailed = true;
				}
			);
			return () => ctl.abort();
		}

		let stale = false;
		canvas.toBlob((blob) => {
			if (blob && !stale) file = new File([blob], nameOf(), { type: 'image/png' });
		}, 'image/png');
		return () => (stale = true);
	});

	function onVisibility(): void {
		visible = document.visibilityState !== 'hidden';
		// Said once it is back; a finished video stays as it is.
		if (!visible && video && !file) interrupted = true;
	}

	function choose(patch: Partial<PictureChoices>): void {
		// Switching the places on again asks again after no answer.
		if (patch.placeNames && !found?.names) found = null;
		if (patch.map && !base?.image) base = null;
		retries = 0;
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
<svelte:document onvisibilitychange={onVisibility} />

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
	{#if subject}
		<div class="sheet">
			<header>
				<h4 id="km-picture-title" class:unseen={!!drive}>Picture</h4>
				{#if drive}
					<div class="km-bar kind" role="group" aria-label="Kind">
						{#each kinds as [value, label] (value)}
							<button
								type="button"
								aria-pressed={kind === value}
								onclick={() => choose({ kind: value })}>{label}</button
							>
						{/each}
					</div>
				{/if}
				<button type="button" class="x" aria-label="Close" onclick={close}>
					<span class="material-icons">close</span>
				</button>
			</header>

			<div class="preview">
				<canvas
					bind:this={canvas}
					class:sticker={format === 'sticker'}
					hidden={!loaded || empty || !!videoUrl}
					aria-label="Preview of the picture"
				></canvas>
				{#if videoUrl}
					<video src={videoUrl} autoplay loop muted playsinline aria-label="Preview of the video"
					></video>
				{/if}
				{#if failed}
					<p role="alert">The drive could not be loaded.</p>
				{:else if !loaded}
					<p>Loading…</p>
				{:else if empty}
					<p>{review ? 'No drives to draw.' : 'This drive has no track to draw.'}</p>
				{/if}
				<!-- Over the preview's foot, so it never moves the choices. -->
				<p class="note" role="status" hidden={!note}>{note}</p>
			</div>

			<div class="controls">
				{#if !gpx}
					<div class="km-bar" role="group" aria-label="Format">
						{#each FORMATS.filter(([f]) => !video || f !== 'sticker') as [value, label] (value)}
							<button
								type="button"
								aria-pressed={format === value}
								onclick={() => choose({ format: value })}>{label}</button
							>
						{/each}
					</div>
					<div class="km-bar" role="group" aria-label="Ground">
						{#each GROUNDS as [value, label] (value)}
							<!-- A sticker has no ground. -->
							<button
								type="button"
								disabled={format === 'sticker'}
								aria-pressed={format !== 'sticker' && choices.ground === value}
								onclick={() => choose({ ground: value })}>{label}</button
							>
						{/each}
					</div>
				{/if}
				<div class="switches">
					{#each gpx ? GPX_SWITCHES : drive ? SWITCHES : REVIEW_SWITCHES as [key, label] (key)}
						<label>
							<input
								type="checkbox"
								checked={choices[key] && !(key === 'map' && format === 'sticker')}
								disabled={key === 'map' && format === 'sticker'}
								onchange={(e) => choose({ [key]: e.currentTarget.checked })}
							/>
							{label}
						</label>
					{/each}
				</div>
				<div class="actions">
					{#if shareable}
						<button type="button" class="go" onclick={() => ready && shareFile(ready)}>
							<span class="material-icons">share</span>Share
						</button>
					{/if}
					<button
						type="button"
						class:go={!shareable}
						disabled={!ready}
						onclick={() => ready && saveFile(ready)}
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
	canvas,
	video {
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
	.unseen {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
	.kind {
		width: 220px;
		border: 1px solid var(--km-divider);
		border-radius: 8px;
		overflow: hidden;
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
