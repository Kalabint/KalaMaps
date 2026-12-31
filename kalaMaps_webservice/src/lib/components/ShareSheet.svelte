<!--
  Handing over what is shared: a drive as a link, picture, video or GPX file, the
  live position (device card) as a link, a review (Review page) as a picture or video.
  A link that exists opens here too, to hand it on and to change it.
  Mounted once in the protected layout.
  Three taps share the live position: Share, Create link, Send.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { readable, writable } from 'svelte/store';
	import { MediaQuery } from 'svelte/reactivity';
	import { renderSVG } from 'uqr';
	import Sheet from './Sheet.svelte';
	import TrackRange from './insights/TrackRange.svelte';
	import ShareShows from './ShareShows.svelte';
	import ShareEdit from './ShareEdit.svelte';
	import { loadOwnShares, shareTarget } from '$lib/share/open';
	import { dottedTime, laterToday, shareTime, shareHref } from '$lib/share/labels';
	import {
		TABS,
		loadChoices,
		saveChoices,
		type ShareChoices,
		type ShareTab
	} from '$lib/picture/choices';
	import { recordableType } from '$lib/picture/record';
	import { lazySheet } from '$lib/utils/lazySheet';
	import { places } from '$lib/stores/places';
	import type { ShareChange, ShareRequest } from '$lib/shared/shareRequest';

	const HOUR_MS = 3_600_000;
	let field: HTMLInputElement | undefined = $state();
	/** One copy for the whole sheet: what a tab switches holds in the others. */
	let choices = $state(loadChoices());
	let length = $state<'hour' | 'time' | 'open'>('hour');
	let time = $state('');
	let start = $state<'now' | 'drive'>('now');
	let keep = $state<'week' | 'month' | 'ever'>('week');
	let password = $state('');
	let driveStart = $state<number | null>(null);
	/** When the device's last known position is from. */
	let lastFix = $state<number | null>(null);
	let made = $state<{ url: string | null; expiresAt: number | null } | null>(null);
	let copied = $state(false);
	let busy = $state(false);
	let err = $state('');

	const target = $derived($shareTarget);
	const live = $derived(!!target && !target.drive && !target.period);
	/** The link that exists, when the sheet is open on one. */
	const held = $derived(target?.share);
	const unpaged = readable(null);
	/** A review's range, as the page behind the sheet holds it. */
	const paged = $derived(target?.pages?.state ?? unpaged);
	const shownReview = $derived($paged?.subject ?? target?.period);
	/** A video goes by days: one day is a picture. */
	const oneDay = $derived(
		!!shownReview?.review?.from && shownReview.review.from === shownReview.review.to
	);
	/** The ways to hand it over. */
	const ways = $derived(
		!target
			? []
			: live
				? TABS.filter(([t]) => t === 'link')
				: TABS.filter(([t]) =>
						t === 'video' ? recordableType() && !oneDay : t === 'picture' || !!target.drive
					)
	);
	/** The tab tapped since the sheet opened. */
	let tapped = $state<ShareTab | null>(null);
	// A review opens on what was asked for, and so does a link that exists; only a
	// drive goes by the kept tab.
	const wanted = $derived(
		target?.period
			? (tapped ?? target.as ?? 'picture')
			: target?.share && !tapped
				? 'link'
				: choices.tab
	);
	const tab = $derived(ways.find(([t]) => t === wanted)?.[0] ?? ways[0]?.[0]);
	const drawable = $derived(ways.some(([t]) => t === 'picture'));
	const subject = $derived(
		!target
			? null
			: ($paged?.subject ??
					target.period ??
					(target.drive
						? { serverId: target.serverId, deviceId: target.deviceId, ...target.drive }
						: null))
	);
	/** Where there is width, the picture stands beside every tab, also the link's. */
	const wide = new MediaQuery('min-width: 700px');
	const pictured = $derived(!!tab && (tab !== 'link' || (wide.current && drawable)));
	/** The picture's code, its tiles and drawing, come once it first shows. */
	const drawing = writable(false);
	const Picture = lazySheet(drawing, () => import('./SharePicture.svelte'));
	$effect(() => drawing.set(pictured));

	const canSend = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

	$effect(() => {
		const t = target;
		if (!t) return;
		untrack(() => {
			choices = loadChoices();
			tapped = null;
			length = 'hour';
			start = 'now';
			keep = 'week';
			password = '';
			made = t.share
				? { url: t.share.url && shareHref(t.share.url), expiresAt: t.share.expiresAt }
				: null;
			copied = false;
			err = '';
			driveStart = null;
			lastFix = null;
			const later = new Date(Date.now() + 2 * HOUR_MS);
			time = dottedTime(`${later.getHours()}:00`);
			if (!t.drive && !t.period && !t.share) void readDrive(t.serverId, t.deviceId);
		});
	});

	async function readDrive(serverId: string, deviceId: number): Promise<void> {
		const res = await fetch(`/api/shares?device=${encodeURIComponent(`${serverId}:${deviceId}`)}`, {
			cache: 'no-store'
		}).catch(() => null);
		if (!res?.ok) return;
		const body = await res.json();
		driveStart = body.driveStart ?? null;
		lastFix = body.lastFix ?? null;
	}

	function choose(patch: Partial<ShareChoices>): void {
		choices = { ...choices, ...patch };
		saveChoices(choices);
	}

	/**
	 * The place the way ahead leads to; null when off, or when the remembered one is
	 * not among the places: no other steps in.
	 */
	const destination = $derived(
		live && choices.way ? ($places.find((p) => p.id === choices.placeId)?.id ?? null) : null
	);

	/** The switches of a link being made, kept as the next one's. */
	function switched(c: ShareChange): void {
		if (c.name !== undefined) choose({ deviceName: c.name });
		if (c.places !== undefined) choose({ placeNames: c.places });
		if (c.speed !== undefined) choose({ linkSpeed: c.speed });
		if (c.last !== undefined) choose({ lastPosition: c.last });
		if (c.to === null) choose({ way: false });
		else if (c.to !== undefined) choose({ way: true, placeId: c.to });
	}

	async function create(e: SubmitEvent): Promise<void> {
		e.preventDefault();
		const t = target;
		if (!t) return;
		let window: ShareRequest['window'];
		if (t.drive) {
			window = { kind: 'drive', ...t.drive, keep: keep === 'ever' ? null : keep };
		} else {
			let until: number | null = null;
			if (length === 'hour') until = Date.now() + HOUR_MS;
			if (length === 'time') {
				until = laterToday(time);
				if (until === null) {
					err = 'Pick a time later today.';
					return;
				}
			}
			window = { kind: 'live', start, until };
		}
		const body: ShareRequest = {
			serverId: t.serverId,
			deviceId: t.deviceId,
			window,
			shows: {
				name: choices.deviceName,
				speed: choices.linkSpeed,
				places: choices.placeNames,
				to: destination,
				last: live && start === 'now' && choices.lastPosition
			},
			password: password || null
		};
		busy = true;
		err = '';
		try {
			const res = await fetch('/api/shares', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body)
			});
			const answer = await res.json().catch(() => null);
			if (!res.ok) throw new Error(answer?.message ?? `HTTP ${res.status}`);
			made = { ...answer, url: shareHref(answer.url) };
			void loadOwnShares();
		} catch (e) {
			err = e instanceof Error ? e.message : String(e);
		} finally {
			busy = false;
		}
	}

	async function send(): Promise<void> {
		if (!made?.url) return;
		try {
			await navigator.share({ url: made.url });
		} catch (e) {
			// Closing the phone's sheet is no error; a refusal leaves Copy.
			if (!(e instanceof Error && e.name === 'AbortError')) void copy();
		}
	}

	/** navigator.clipboard is missing on plain http: a selected field does the same. */
	async function copy(): Promise<void> {
		if (!made?.url) return;
		try {
			await navigator.clipboard.writeText(made.url);
			copied = true;
		} catch {
			field?.select();
			copied = !!field && document.execCommand('copy');
		}
	}

	const qr = $derived(made?.url ? renderSVG(made.url, { border: 4, ecc: 'M' }) : '');
</script>

{#snippet handover(url: string)}
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- uqr's own SVG of our link -->
	<div class="qr" role="img" aria-label="QR code of the link">{@html qr}</div>
	<input
		bind:this={field}
		class="link"
		type="text"
		readonly
		value={url}
		aria-label="Link"
		onfocus={(e) => e.currentTarget.select()}
	/>
	<div class="actions">
		<button type="button" onclick={() => void copy()}>
			<span class="material-icons">{copied ? 'check' : 'content_copy'}</span>
			{copied ? 'Copied' : 'Copy'}
		</button>
		{#if canSend}
			<button type="button" class="go" onclick={() => void send()}>
				<span class="material-icons">send</span>Send
			</button>
		{/if}
	</div>
{/snippet}

<Sheet
	open={!!target}
	onclose={() => shareTarget.set(null)}
	class="km-share{drawable ? ' drawn' : ''}"
	labelledby="km-share-title"
>
	{#if target}
		{@const many = ways.length > 1}
		{#snippet pager()}
			{#if $paged && target?.pages}
				{@const pages = target.pages}
				<div class="range">
					<TrackRange
						bind:t_start={() => $paged.start, pages.setStart}
						bind:t_end={() => $paged.end, pages.setEnd}
					/>
				</div>
			{/if}
		{/snippet}
		<div class="frame" class:drawn={drawable}>
			<header>
				<div class="title" class:unseen={many}>
					<h4 id="km-share-title">
						{target.edit
							? 'Edit link'
							: (held?.live ?? live)
								? 'Share position'
								: target.period
									? 'Share this review'
									: 'Share this drive'}
					</h4>
					{#if target.name}<p>{target.name}</p>{/if}
				</div>
				{#if many}
					<div class="seg tabs" role="group" aria-label="As">
						{#each ways as [value, label] (value)}
							<button
								type="button"
								aria-pressed={tab === value}
								onclick={() => {
									tapped = value;
									// The kept tab is the drives'.
									if (!target?.period) choose({ tab: value });
								}}>{label}</button
							>
						{/each}
					</div>
				{/if}
				<button type="button" class="x" aria-label="Close">
					<span class="material-icons">close</span>
				</button>
			</header>

			{#if ways.some(([t]) => t === 'link')}
				<!-- Kept while another tab shows: a link made stays at hand. -->
				<form onsubmit={create} hidden={tab !== 'link'}>
					{#if made}
						<p class="done" role="status">
							{made.expiresAt === null
								? (held?.live ?? live)
									? 'Shared until you stop it'
									: 'The link stays until you end it'
								: `${(held?.live ?? live) ? 'Shared' : 'The link works'} until ${shareTime(made.expiresAt)}`}
						</p>
						{#if made.url && !target.edit}{@render handover(made.url)}{/if}
						{#if held}
							{#key held.id}<ShareEdit id={held.id} placeId={choices.placeId} />{/key}
						{/if}
						{#if made.url && target.edit}{@render handover(made.url)}{/if}
					{:else}
						{#if live}
							<div class="row">
								<span class="what">For</span>
								<div class="seg" role="group" aria-label="For how long">
									{#each [['hour', '1 hour'], ['time', 'Until'], ['open', 'Until I stop']] as const as [key, text] (key)}
										<button
											type="button"
											aria-pressed={length === key}
											onclick={() => (length = key)}>{text}</button
										>
									{/each}
								</div>
							</div>
							{#if length === 'time'}
								<input
									class="time"
									type="text"
									inputmode="decimal"
									placeholder="17.30"
									bind:value={time}
									onblur={() => (time = dottedTime(time))}
									oninput={() => (err = '')}
									aria-label="Until when today"
								/>
							{/if}
							<div class="row">
								<span class="what">From</span>
								<div class="seg" role="group" aria-label="From when">
									<button
										type="button"
										aria-pressed={start === 'now'}
										onclick={() => (start = 'now')}>Now</button
									>
									<button
										type="button"
										aria-pressed={start === 'drive'}
										disabled={driveStart === null}
										onclick={() => (start = 'drive')}
										>{driveStart === null
											? 'No drive running'
											: `This drive, ${shareTime(driveStart)}`}</button
									>
								</div>
							</div>
						{:else}
							<div class="row">
								<span class="what">Lasts</span>
								<div class="seg" role="group" aria-label="How long the link works">
									{#each [['week', 'A week'], ['month', 'A month'], ['ever', 'No end']] as const as [key, text] (key)}
										<button type="button" aria-pressed={keep === key} onclick={() => (keep = key)}
											>{text}</button
										>
									{/each}
								</div>
							</div>
						{/if}

						<ShareShows
							name={choices.deviceName}
							placeNames={choices.placeNames}
							speed={choices.linkSpeed}
							last={live && start === 'now' ? choices.lastPosition : null}
							{lastFix}
							to={destination}
							way={live ? 'choose' : null}
							placeId={choices.placeId}
							change={switched}
						/>
						<input
							class="pw"
							type="text"
							bind:value={password}
							placeholder="Password (optional)"
							aria-label="Password (optional)"
							autocomplete="off"
						/>
						{#if err}<p class="err" role="alert">{err}</p>{/if}
						<div class="actions">
							<button type="submit" class="go" disabled={busy}>
								<span class="material-icons">link</span>Create link
							</button>
						</div>
					{/if}
				</form>
			{/if}
			{#if subject && tab && pictured && $Picture}
				{@const Body = $Picture}
				<div class="body">
					<Body
						{subject}
						kind={tab === 'link' ? 'picture' : tab}
						only={tab === 'link'}
						{choices}
						{choose}
						pager={target.pages ? pager : undefined}
						stale={!!$paged && !$paged.current}
						failed={!!$paged?.failed}
					/>
				</div>
			{/if}
		</div>
	{/if}
</Sheet>

<style>
	:global(dialog.km-sheet.km-share) {
		max-width: 420px;
		--km-sheet-icon-gap: 6px;
	}
	/* Where there is a picture to show, one size for every tab: the tabs stay put. */
	:global(dialog.km-sheet.km-share.drawn) {
		max-width: 560px;
		height: calc(100dvh - 24px);
		max-height: none;
	}
	.frame {
		display: flex;
		flex-direction: column;
		height: 100%;
	}
	/* The range as a box, as a page of cards has it. */
	.range {
		margin: 0 16px;
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-border-field);
		border-radius: 10px;
		overflow: hidden;
		flex: none;
	}
	.range :global(.fold-line) {
		border-top: none;
	}
	.body {
		flex: 1;
		min-height: 0;
	}
	.tabs {
		flex: 1;
		max-width: 360px;
		margin: 0 auto;
	}
	.x {
		justify-content: center;
		align-items: center;
		min-width: 44px;
		min-height: 44px;
	}
	.unseen {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
	form[hidden] {
		display: none;
	}
	form {
		width: 100%;
		max-width: 420px;
		align-self: center;
		box-sizing: border-box;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 8px 14px max(12px, env(safe-area-inset-bottom));
	}
	header {
		gap: 8px;
		padding: 8px 8px 0 14px;
	}
	.title {
		min-width: 0;
	}
	header p {
		margin: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.row {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.what {
		width: 40px;
		flex: none;
		font-size: 13px;
		color: var(--km-text-muted);
	}
	.row .seg {
		flex: 1;
		min-width: 0;
	}
	/* Equal cells; a longer word still gets the room it needs. */
	.seg > button {
		flex: 1;
		min-height: 44px;
	}
	.seg > button:disabled {
		opacity: 0.45;
		cursor: default;
	}
	.time,
	.pw,
	.link {
		box-sizing: border-box;
		min-height: 44px;
		padding: 0 10px;
		background: var(--km-surface);
		border: 1px solid var(--km-border-strong);
		border-radius: 8px;
		color: var(--km-text);
		font: inherit;
		font-size: 16px;
	}
	.pw,
	.link,
	.time {
		width: 100%;
	}
	.link {
		font-size: 13px;
	}
	.err {
		margin: -4px 0 0;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.err {
		color: var(--km-danger);
	}
	.done {
		margin: 0;
		font-size: 14px;
		font-weight: 600;
		text-align: center;
	}
	/* Dark modules on light in both themes: what a camera reads. */
	.qr {
		align-self: center;
		width: min(220px, 60vw);
		line-height: 0;
		border-radius: 8px;
		overflow: hidden;
	}
	.qr :global(svg) {
		width: 100%;
		height: auto;
	}
	/* Two columns: the picture from edge to edge, 9:16 of the dialog's height, and the
	   choices. SharePicture puts its preview in `shot` and its choices in `body`. */
	@media (min-width: 700px) {
		:global(dialog.km-sheet.km-share.drawn) {
			--km-share-height: min(860px, calc(100dvh - 48px));
			width: fit-content;
			max-width: calc(100vw - 48px);
			height: var(--km-share-height);
			overflow: hidden;
		}
		.frame.drawn {
			--side: 348px;
			display: grid;
			/* Stated, not sized by the picture: its code arrives after the dialog. */
			grid-template-columns:
				min(calc((var(--km-share-height) - 2px) * 9 / 16), calc(100vw - 50px - var(--side)))
				var(--side);
			grid-template-rows: auto minmax(0, 1fr);
			grid-template-areas: 'shot head' 'shot body';
		}
		.drawn header {
			grid-area: head;
			padding: 12px 8px 0 16px;
		}
		.drawn .tabs {
			max-width: none;
			margin: 0;
		}
		.drawn .body {
			display: contents;
		}
		.drawn form {
			grid-area: body;
			align-self: stretch;
			max-width: none;
			min-height: 0;
		}
	}
</style>
