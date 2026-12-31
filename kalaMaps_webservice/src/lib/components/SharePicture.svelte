<!--
  The picture half of the share sheet: a drive as a picture, a short video or a GPX
  file, or a review of a month or year as a picture or video. A large preview, format, ground
  and switches for what it carries, then Share and Save; where the sheet is wide the
  preview and the choices are two columns of its grid (areas `shot` and `body`). Pictures are drawn here on a
  canvas at output size and only scaled for the preview; the video is recorded from
  that canvas. Only the places' names and the map ask another server
  (lib/picture/places, basemap). ShareSheet loads it when one of its tabs is opened.
-->
<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { fetchDriveTrack } from '$lib/utils/tripReplayApi';
	import { tripHref } from '$lib/utils/urlState';
	import {
		FORMATS,
		GPX_SWITCHES,
		GROUNDS,
		REVIEW_SWITCHES,
		SWITCHES,
		type ShareChoices
	} from '$lib/picture/choices';
	import { drawPicture, pictureInk } from '$lib/picture/draw';
	import { frameCanvas, pictureFilm } from '$lib/picture/film';
	import { reviewFilm } from '$lib/picture/reviewFilm';
	import { containerOf, recordableType, recordVideo } from '$lib/picture/record';
	import { timelineOf } from '$lib/picture/timeline';
	import {
		buildPicture,
		buildReview,
		type PictureChoices,
		type PictureKind,
		type PictureStats,
		type ReviewPicture
	} from '$lib/picture/model';
	import { renderBasemap, type BasemapRequest } from '$lib/picture/basemap';
	import type { PictureDrive, PictureReview } from '$lib/share/open';
	import { framesOf, namedSpots } from '$lib/picture/reviewTrack';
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

	let {
		subject,
		kind,
		choices,
		choose,
		only = false,
		pager,
		stale = false,
		failed: unread = false
	}: {
		subject: PictureDrive | PictureReview;
		kind: PictureKind;
		choices: ShareChoices;
		choose: (patch: Partial<ShareChoices>) => void;
		/** The preview alone: the sheet's Link tab has its own choices beside it. */
		only?: boolean;
		/** The control of a review's period. */
		pager?: Snippet;
		/** The period asked for is still on its way: the picture is the former one's. */
		stale?: boolean;
		/** It could not be read. */
		failed?: boolean;
	} = $props();

	let canvas: HTMLCanvasElement | undefined = $state();
	let loaded = $state.raw<Loaded | null>(null);
	let failed = $state(false);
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

	/** Only a drive has a GPX file and coordinates. */
	const drive = $derived('review' in subject ? null : subject);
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

	/** A review's sheet keeps what it has read while its period changes. */
	const loadKey = $derived(
		'review' in subject ? `review|${subject.serverId}|${subject.deviceId}` : subject
	);

	$effect(() => {
		void loadKey;
		const d = untrack(() => subject);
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
		};
	});

	// An answer counts only for the ends it was asked for.
	const wantPlaces = $derived(drawing.placeNames);
	/** The review shown, which changes with the period while the sheet stays. */
	const paged = $derived(loaded && 'review' in subject ? subject : null);
	const frames = $derived(
		paged ? framesOf(paged.ways, paged.starts, paged.review.usualPlace) : null
	);
	type Area = 'main' | 'all' | 'view';
	/** The frame as the page showed it on opening; it stays over a change of period. */
	let picked = $state<Area>(
		untrack(() =>
			!('review' in subject) ? 'main' : subject.view ? 'view' : subject.all ? 'all' : 'main'
		)
	);
	/** The frames there are to pick from; none where there is only one. */
	const areas = $derived.by(() => {
		const out: [Area, string][] = [];
		if (frames?.main) out.push(['main', 'Main area']);
		if (frames && (frames.main || paged?.view)) out.push(['all', 'Everything']);
		if (paged?.view) out.push(['view', 'This view']);
		return out.length > 1 ? out : [];
	});
	/** A review's ways as they are drawn, and what the line art is fitted to. */
	const area = $derived(picked === 'main' && !frames?.main ? 'all' : picked);
	const bounds = $derived(
		area === 'view' && paged?.view
			? paged.view
			: frames && ((area === 'main' && frames.main) || frames.all)
	);
	const frameKey = $derived(JSON.stringify(bounds));
	/** The ways read for a frame; the former ones are drawn until these are there. */
	let framed = $state.raw<(ReviewPicture & { starts: number[]; of: string }) | null>(null);
	const frameOf = $derived(paged ? `${paged.review.period}|${frameKey}` : '');
	const framing = $derived(!!paged && framed?.of !== frameOf);
	$effect(() => {
		const r = paged;
		const of = frameOf;
		if (!r) return;
		const box = JSON.parse(untrack(() => frameKey)) as ReviewPicture['bounds'];
		let over = false;
		void r.frame(box).then((read) => {
			if (!over) framed = { data: r.review, bounds: box, ...read, of };
		});
		return () => (over = true);
	});
	const review = $derived(paged ? framed : null);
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
		const { from, to } = loaded.drive;
		return buildPicture(loaded.points, loaded.stats, from, to, drawing, names);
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
		unread
			? 'The review could not be loaded.'
			: stale
				? 'Loading…'
				: !loaded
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
		const usual = untrack(() => paged)?.review.usualPlace;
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
		const wait = looking || mapping || stale || framing;
		const period = review?.data.period;
		const shown = visible;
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
				? reviewFileName(period!, c.format, named, extension)
				: pictureFileName(l.drive.from, c.format, named, extension);

		if (mime) {
			if (!shown) return;
			const paint = l.review
				? reviewFilm(m, review!, !!(c.deviceName && l.device), ink, family, l.logo, map)
				: pictureFilm(m, timelineOf(splitRuns(l.points)), ink, family, l.logo, map);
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
					} else if (document.visibilityState !== 'hidden') videoFailed = true;
				},
				() => {
					if (!ctl.signal.aborted) videoFailed = true;
				}
			);
			return () => ctl.abort();
		}

		let over = false;
		canvas.toBlob((blob) => {
			if (blob && !over) file = new File([blob], nameOf(), { type: 'image/png' });
		}, 'image/png');
		return () => (over = true);
	});

	function onVisibility(): void {
		visible = document.visibilityState !== 'hidden';
		// Said once it is back; a finished video stays as it is.
		if (!visible && video && !file) interrupted = true;
	}

	function pick(patch: Partial<ShareChoices>): void {
		// Switching the places on again asks again after no answer.
		if (patch.placeNames && !found?.names) found = null;
		if (patch.map && !base?.image) base = null;
		choose(patch);
	}
</script>

<svelte:document onvisibilitychange={onVisibility} />

<div class="picture">
	<div class="preview" class:stale aria-busy={stale}>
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
	</div>

	<div class="controls" hidden={only}>
		{@render pager?.()}
		{#if !gpx}
			<div class="seg" role="group" aria-label="Format">
				{#each FORMATS.filter(([f]) => !video || f !== 'sticker') as [value, label] (value)}
					<button
						type="button"
						aria-pressed={format === value}
						onclick={() => pick({ format: value })}>{label}</button
					>
				{/each}
			</div>
			<div class="seg" role="group" aria-label="Ground">
				{#each GROUNDS as [value, label] (value)}
					<button
						type="button"
						aria-pressed={choices.ground === value}
						onclick={() => pick({ ground: value })}>{label}</button
					>
				{/each}
			</div>
		{/if}
		<div class="switches">
			{#each gpx ? GPX_SWITCHES : drive ? SWITCHES : REVIEW_SWITCHES as [key, label] (key)}
				<label>
					<input
						type="checkbox"
						checked={choices[key]}
						onchange={(e) => pick({ [key]: e.currentTarget.checked })}
					/>
					{label}
				</label>
			{/each}
			{#if areas.length}
				<!-- Two take the switches' free cell, three a line of their own. -->
				<div class="seg area" class:wide={areas.length > 2} role="group" aria-label="Area">
					{#each areas as [value, label] (value)}
						<button type="button" aria-pressed={area === value} onclick={() => (picked = value)}
							>{label}</button
						>
					{/each}
				</div>
			{/if}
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
		<!-- Under the buttons, its line held free: over the picture it hid the credits. -->
		<p class="note" role="status">{note}</p>
	</div>
</div>

<style>
	.picture {
		display: grid;
		/* The preview keeps some height; an open date panel makes the choices scroll. */
		grid-template-rows: minmax(120px, 1fr) minmax(0, auto);
		grid-template-columns: minmax(0, 1fr);
		height: 100%;
	}
	.preview {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 0;
		padding: 0 16px 10px;
	}
	.stale > * {
		opacity: 0.4;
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
	p {
		color: var(--km-text-muted);
		font-size: 13px;
	}
	.controls {
		display: flex;
		flex-direction: column;
		min-height: 0;
		overflow-y: auto;
		gap: 8px;
		padding-bottom: max(12px, env(safe-area-inset-bottom));
	}
	/* A column that runs out of height scrolls; its rows keep theirs. */
	.controls > :global(*) {
		flex: none;
	}
	.controls[hidden] {
		display: none;
	}
	.seg {
		margin: 0 16px;
	}
	.seg > button {
		flex: 1;
		min-height: 44px;
	}
	.note {
		min-height: 16px;
		margin: -4px 16px -8px;
		line-height: 16px;
		text-align: center;
		color: var(--km-text);
		font-size: 12px;
	}
	.switches {
		display: grid;
		grid-template-columns: 1fr 1fr;
		column-gap: 8px;
		padding: 0 16px;
	}
	.switches .area {
		margin: 0;
		align-self: center;
	}
	.switches .area.wide {
		grid-column: 1 / -1;
	}
	.area > button {
		padding: 0 4px;
		font-size: 12px;
		white-space: nowrap;
	}
	label {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		font-size: 13px;
		cursor: pointer;
	}
	input {
		flex: none;
		width: 18px;
		height: 18px;
		accent-color: var(--km-accent);
	}
	.actions {
		padding: 0 16px;
	}
	.actions button {
		min-height: 46px;
	}
	/* A column each of the sheet's grid: a desktop, and a phone on its side. */
	@media (min-width: 700px) {
		.picture {
			display: contents;
		}
		.preview {
			grid-area: shot;
			min-width: 0;
			padding: 0;
			border-right: 1px solid var(--km-divider-soft);
			background: var(--km-surface-deep);
		}
		canvas,
		video {
			border-radius: 0;
			box-shadow: none;
		}
		.controls {
			grid-area: body;
			min-height: 0;
			overflow-y: auto;
			gap: 12px;
			padding-top: 14px;
		}
	}
</style>
