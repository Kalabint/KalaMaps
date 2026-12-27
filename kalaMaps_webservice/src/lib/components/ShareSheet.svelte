<!--
  Making a share link, for the live position (device card) or one drive
  (TripLinks): how long, what the page shows, then handing it over. A modal
  <dialog> the phone's back button closes, mounted once in the protected layout.
  Three taps share the live position: Share, Create link, Send.
-->
<script lang="ts">
	import { pushState } from '$app/navigation';
	import { untrack } from 'svelte';
	import { renderSVG } from 'uqr';
	import { loadOwnShares, shareTarget } from '$lib/share/open';
	import { laterToday, shareTime, shareHref } from '$lib/share/labels';
	import { places } from '$lib/stores/places';
	import { AROUND_SHARE, TRIM_M, TRIM_SHARE } from '$lib/picture/track';
	import type { ShareRequest } from '$lib/shared/shareRequest';

	const HOUR_MS = 3_600_000;
	const STORE = 'km.share';

	/** The switches as this browser last left them. */
	const remembered = {
		name: true,
		speed: true,
		places: false,
		/** Start shown, kept apart: a live link and a drive are different questions. */
		liveStart: true,
		driveEnds: false,
		way: false,
		placeId: null as number | null
	};

	let dialog: HTMLDialogElement | undefined = $state();
	let shows = $state({ ...remembered });
	let length = $state<'hour' | 'time' | 'open'>('hour');
	let time = $state('');
	let start = $state<'now' | 'drive'>('now');
	let keep = $state<'week' | 'month' | 'ever'>('week');
	let password = $state('');
	let driveStart = $state<number | null>(null);
	let made = $state<{ url: string; expiresAt: number | null } | null>(null);
	let copied = $state(false);
	let busy = $state(false);
	let err = $state('');
	/** Whether the history holds the entry this sheet pushed. */
	let entry = false;

	const target = $derived($shareTarget);
	const live = $derived(!!target && !target.drive);
	const canSend = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

	$effect(() => {
		const t = target;
		if (!dialog) return;
		if (!t) {
			if (dialog.open) dialog.close();
			return;
		}
		untrack(() => {
			try {
				shows = { ...remembered, ...JSON.parse(localStorage.getItem(STORE) ?? '{}') };
			} catch {
				shows = { ...remembered };
			}
			length = 'hour';
			start = 'now';
			keep = 'week';
			password = '';
			made = t.share ? { url: shareHref(t.share.url), expiresAt: t.share.expiresAt } : null;
			copied = false;
			err = '';
			driveStart = null;
			const later = new Date(Date.now() + 2 * HOUR_MS);
			time = `${String(later.getHours()).padStart(2, '0')}:00`;
			if (!t.drive && !t.share) void readDrive(t.serverId, t.deviceId);
		});
		if (!dialog.open) {
			dialog.showModal();
			untrack(() => pushState('', {}));
			entry = true;
		}
	});

	async function readDrive(serverId: string, deviceId: number): Promise<void> {
		const res = await fetch(`/api/shares?device=${encodeURIComponent(`${serverId}:${deviceId}`)}`, {
			cache: 'no-store'
		}).catch(() => null);
		if (res?.ok) driveStart = (await res.json()).driveStart ?? null;
	}

	/** The place the way ahead leads to; null when off or there is none. */
	const destination = $derived(
		live && shows.way
			? ($places.find((p) => p.id === shows.placeId)?.id ?? $places[0]?.id ?? null)
			: null
	);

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
				name: shows.name,
				speed: shows.speed,
				places: shows.places,
				ends: t.drive ? shows.driveEnds : shows.liveStart,
				to: destination
			},
			password: password || null
		};
		localStorage.setItem(STORE, JSON.stringify(shows));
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
		if (!made) return;
		try {
			await navigator.share({ url: made.url });
		} catch (e) {
			// Closing the phone's sheet is no error; a refusal leaves Copy.
			if (!(e instanceof Error && e.name === 'AbortError')) void copy();
		}
	}

	/** navigator.clipboard is missing on plain http: a selected field does the same. */
	async function copy(): Promise<void> {
		if (!made) return;
		try {
			await navigator.clipboard.writeText(made.url);
			copied = true;
		} catch {
			const field = dialog?.querySelector<HTMLInputElement>('input.link');
			field?.select();
			copied = !!field && document.execCommand('copy');
		}
	}

	function close(): void {
		shareTarget.set(null);
		if (entry) {
			entry = false;
			history.back();
		}
	}

	/** The back button took the entry: close without going back a second time. */
	function onPopState(): void {
		if (!entry) return;
		entry = false;
		shareTarget.set(null);
	}

	const qr = $derived(made ? renderSVG(made.url, { border: 4, ecc: 'M' }) : '');
</script>

<svelte:window onpopstate={onPopState} />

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

<dialog
	bind:this={dialog}
	class="km-share"
	aria-labelledby="km-share-title"
	oncancel={(e) => {
		e.preventDefault();
		close();
	}}
	onclick={(e) => {
		if (e.target === dialog) close();
	}}
>
	{#if target}
		<form onsubmit={create}>
			<header>
				<div>
					<h4 id="km-share-title">{live ? 'Share position' : 'Share this drive'}</h4>
					{#if target.name}<p>{target.name}</p>{/if}
				</div>
				<button type="button" class="x" aria-label="Close" onclick={close}>
					<span class="material-icons">close</span>
				</button>
			</header>

			{#if made}
				<p class="done" role="status">
					{made.expiresAt === null
						? live
							? 'Shared until you stop it'
							: 'The link stays until you end it'
						: `${live ? 'Shared' : 'The link works'} until ${shareTime(made.expiresAt)}`}
				</p>
				<!-- eslint-disable-next-line svelte/no-at-html-tags -- uqr's own SVG of our link -->
				<div class="qr" role="img" aria-label="QR code of the link">{@html qr}</div>
				<input
					class="link"
					type="text"
					readonly
					value={made.url}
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
			{:else}
				{#if live}
					<div class="row">
						<span class="what">For</span>
						<div class="km-bar" role="group" aria-label="For how long">
							{#each [['hour', '1 hour'], ['time', 'Until'], ['open', 'Until I stop']] as const as [key, text] (key)}
								<button type="button" aria-pressed={length === key} onclick={() => (length = key)}
									>{text}</button
								>
							{/each}
						</div>
					</div>
					{#if length === 'time'}
						<input
							class="time"
							type="time"
							bind:value={time}
							oninput={() => (err = '')}
							aria-label="Until when today"
						/>
					{/if}
					<div class="row">
						<span class="what">From</span>
						<div class="km-bar" role="group" aria-label="From when">
							<button type="button" aria-pressed={start === 'now'} onclick={() => (start = 'now')}
								>Now</button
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
						<div class="km-bar" role="group" aria-label="How long the link works">
							{#each [['week', 'A week'], ['month', 'A month'], ['ever', 'No end']] as const as [key, text] (key)}
								<button type="button" aria-pressed={keep === key} onclick={() => (keep = key)}
									>{text}</button
								>
							{/each}
						</div>
					</div>
				{/if}

				<fieldset>
					<legend>The page shows</legend>
					{@render toggle('Device name', shows.name, (v) => (shows.name = v))}
					{@render toggle('Speed', shows.speed, (v) => (shows.speed = v))}
					{@render toggle('Names of my places', shows.places, (v) => (shows.places = v))}
					{#if live}
						{@render toggle('Where it started', shows.liveStart, (v) => (shows.liveStart = v))}
						{@render toggle(
							'Way ahead and arrival',
							shows.way && $places.length > 0,
							(v) => (shows.way = v),
							!$places.length
						)}
						{#if destination !== null}
							<label class="switch">
								<span>Arrival at</span>
								<select
									value={destination}
									onchange={(e) => (shows.placeId = Number(e.currentTarget.value))}
								>
									{#each $places as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
								</select>
							</label>
						{:else if !$places.length}
							<p class="hint">Name a place first to show the way there.</p>
						{/if}
					{:else}
						{@render toggle('Start and end', shows.driveEnds, (v) => (shows.driveEnds = v))}
					{/if}
				</fieldset>
				{#if live ? !shows.liveStart : !shows.driveEnds}
					<p class="hint">
						{#if live}
							Hidden: the first {TRIM_M} m, and anything within {TRIM_M * AROUND_SHARE} m of the start.
						{:else}
							Hidden: {TRIM_M} m at each end, on a drive under {TRIM_M / TRIM_SHARE / 1000} km {TRIM_SHARE *
								100} % of it.
						{/if}
					</p>
				{/if}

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
</dialog>

<style>
	.km-share {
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
	.km-share::backdrop {
		background: var(--km-backdrop);
	}
	@media (min-width: 700px) {
		.km-share {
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
		gap: 8px;
	}
	header > div {
		min-width: 0;
	}
	h4 {
		margin: 0;
		font-size: 15px;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	header p {
		margin: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.x {
		display: flex;
		padding: 6px;
		background: none;
		border: none;
		color: var(--km-text-5);
		cursor: pointer;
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
	.row .km-bar {
		flex: 1;
		min-width: 0;
	}
	.km-bar > button {
		flex: auto;
		min-height: 40px;
	}
	.km-bar > button:disabled {
		opacity: 0.45;
		cursor: default;
	}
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
		min-height: 40px;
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
		background: var(--km-primary-strong);
		border-color: var(--km-primary-strong);
	}
	.switch input:checked::after {
		left: 20px;
		background: var(--km-on-accent);
	}
	.switch input:disabled {
		opacity: 0.4;
		cursor: default;
	}
	select,
	.time,
	.pw,
	.link {
		box-sizing: border-box;
		min-height: 40px;
		padding: 0 10px;
		background: var(--km-surface);
		border: 1px solid var(--km-border-strong);
		border-radius: 8px;
		color: var(--km-text);
		font: inherit;
		font-size: 16px;
	}
	select {
		max-width: 60%;
		font-size: 14px;
	}
	.pw,
	.link,
	.time {
		width: 100%;
	}
	.link {
		font-size: 13px;
	}
	.hint,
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
	.actions {
		display: flex;
		gap: 8px;
	}
	.actions button {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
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
	.actions button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.actions .material-icons {
		font-size: 18px;
	}
</style>
