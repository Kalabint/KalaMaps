<!--
  The selected device's card on /map, after Traccar's StatusCard: a floating
  card with the device's name, its position items (the positionItems pref) and
  the actions. "Selected" is the camera follow (followDevice), set from a live
  marker or a list row; the card is a view of it.

  The card opens only on a user selection: a click on a live marker or a list
  row goes through selectDevice (cardDismissed.ts): it follows and shows the card, but with the card
  closed a click on another device only follows it. A follow set by code
  (/insights/live-delta picking a device to follow) leaves it closed.
  Close hides the card only: the follow goes on until the device is clicked
  again (that click shows the card; clicking with the card open clears the follow). A change of page closes it and keeps the follow (the protected layout);
  any change of the follow closes it too, and a click shows it again at its
  home place; clearing the follow removes it. A full page
  reload forgets.

  Placement: bottom centre of the map on a phone. On a desktop its foot is level
  with the panel's: centred in the free map, or beside the sidebar column
  (--km-column) and above the map's scale while a live vehicle's gauges take the
  right corner; it glides between the two, unless it has been dragged. `bottomInset` is how far the layout's bottom slot reaches up over
  the map (phone: the menu and the drive card); the wrapper stops above it, and
  only the card itself takes pointer events, so the markers stay clickable.
  A double click anywhere on the card closes it, like the × (and never reaches
  the map, so no zoom); on the action links and buttons it only stops there, so
  a navigation is not doubled by a close.
  Dragged by its header with plain pointer events, kept inside that wrapper.

  The gear is a link to the device's settings page (/settings/devices/[ref]).

  The first picture is the last shape: what an answer fills in has its place
  from the start (parked since or the speed, the naming button, the place's name in the
  head), own shares are read before a card asks, and every line stays one line.
-->
<script lang="ts">
	import { noticeClear } from '$lib/notices/place';
	import { LiveData, followDevice } from '$lib/stores/shared';
	import { cardNode, cardOpen, stripNode } from '$lib/stores/cardDismissed';
	import { deviceInfo } from '$lib/stores/deviceInfo';
	import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
	import { deviceHref } from '$lib/utils/urlState';
	import { pointRouteStats } from '$lib/stores/pointRoute';
	import { deviceCardKeys, USER_PREFS_DEFAULTS, type UserPrefs } from '$lib/userPrefs';
	import { buildCardRows, type CardRow } from '$lib/utils/deviceCardRows';
	import { watchParked } from '$lib/utils/parkedState.svelte';
	import { cardCoverTop, clampOffset, FOLLOW_BAND_PX } from '$lib/utils/cardPlacement';
	import { statsAccess } from '$lib/stores/statsAccess';
	import { nameSpot, places } from '$lib/stores/places';
	import { PLACE_ICONS, placeAt } from '$lib/utils/places';
	import { INSIGHTS_TOOLS } from '$lib/components/insights/tools';
	import { endShare, loadOwnShares, openShare, ownShares, shareTarget } from '$lib/share/open';
	import { shareTime } from '$lib/share/labels';

	let {
		devices = [],
		prefs = USER_PREFS_DEFAULTS,
		bottomInset = 0,
		card: cardEl = $bindable()
	}: {
		devices?: { serverId: string; deviceId?: number; id?: number; name?: string; note?: string }[];
		prefs?: UserPrefs;
		bottomInset?: number;
		/** The card's element while it is open. */
		card?: HTMLDivElement | null;
	} = $props();

	const CLOCK_TICK_MS = 1000;

	let off = $state({ x: 0, y: 0 });
	/** The home's margin-left a dragged card keeps, so that it stays where it was put. */
	let pin = $state<{ left: number; bottom: number } | null>(null);
	let now = $state(Date.now());
	let wrapEl = $state<HTMLDivElement>();

	// The card opens at home every time: a drag lasts as long as the card is up.
	$effect(() => {
		void $followDevice;
		void $cardOpen;
		off = { x: 0, y: 0 };
		pin = null;
	});

	let id = $derived($followDevice);
	let open = $derived(id !== null && $cardOpen);

	// The relative times move on a clock tick, only while the card is up. A 30 s tick
	// left "Fix time (now)" standing for up to 30 s beside the strip's lag (measured on
	// /map: card "now" at 6-8 s true age); the seconds ladder needs the 1 s.
	$effect(() => {
		if (!open) return;
		now = Date.now();
		const t = setInterval(() => (now = Date.now()), CLOCK_TICK_MS);
		return () => clearInterval(t);
	});

	/** The device's row of the list: its name and note. */
	let inList = $derived(
		devices.find(
			(d) => deviceRefKey({ serverId: d.serverId, deviceId: (d.deviceId ?? d.id)! }) === id
		)
	);
	let name = $derived.by(() => {
		if (id === null) return '';
		return (
			inList?.name ?? $LiveData.devices[id]?.name ?? `Device ${parseDeviceRefKey(id)?.deviceId}`
		);
	});
	let position = $derived(id === null ? undefined : $LiveData.positions[id]);
	let info = $derived(id === null ? null : ($deviceInfo.byDevice[id] ?? null));

	// Since when it stands: asked as the card opens and as the device comes to rest.
	const watched = watchParked(
		() => (open ? id : null),
		() => position,
		() => now
	);
	let stand = $derived(watched.stand);
	let parked = $derived(stand?.parked ?? null);

	// The place it stands in, by the same answer.
	let here = $derived(parked ? placeAt($places, parked.lat, parked.lon) : null);

	// A report without satellites carries a fresh time on a held position. A boolean,
	// so that the time is asked once per loss and not at every fix.
	let noSat = $derived(open && position?.attributes?.sat === 0);
	let satAnswer = $state.raw<{ key: string; at: number } | null>(null);
	let satAt = $derived(satAnswer && satAnswer.key === id ? satAnswer.at : null);
	$effect(() => {
		satAnswer = null;
		const ref = noSat && id !== null ? parseDeviceRefKey(id) : null;
		if (!ref) return;
		const key = deviceRefKey(ref);
		const abort = new AbortController();
		void (async () => {
			try {
				const res = await fetch(
					`/api/devices/${ref.deviceId}/last?server=${encodeURIComponent(ref.serverId)}`,
					{ signal: abort.signal }
				);
				if (!res.ok) return;
				const { fix } = (await res.json()) as { fix: { satTs: number | null } | null };
				if (!abort.signal.aborted && fix?.satTs != null) satAnswer = { key, at: fix.satTs };
			} catch {
				// No answer: the row says "No satellites".
			}
		})();
		return () => abort.abort();
	});

	// The caller's links, one list for all devices: read with the map, again as the
	// card opens and as the sheet closes, not per device. So the first picture of a
	// card knows whether there is one.
	$effect(() => {
		void open;
		if (!$shareTarget) void loadOwnShares();
	});
	let target = $derived(id === null ? null : parseDeviceRefKey(id));
	// Links to where this device is now; `now` ticks, so an ended one leaves.
	let shared = $derived(
		$ownShares.filter(
			(s) =>
				!s.over &&
				s.live &&
				s.serverId === target?.serverId &&
				s.deviceId === target?.deviceId &&
				(s.to === null || s.to > now)
		)
	);
	/** The one that ends last: one without an end before any with one. */
	let last = $derived(
		shared.toSorted((a, b) => (b.to ?? Infinity) - (a.to ?? Infinity))[0] ?? null
	);
	async function endAll(): Promise<void> {
		for (const s of shared) await endShare(s.id);
	}

	/** Rows this device has shown: a fix without the reading does not take one away. */
	let held = $derived.by(() => {
		void id;
		return new Map<string, CardRow>();
	});
	let rows = $derived.by(() => {
		const built = buildCardRows(
			deviceCardKeys(prefs, id),
			{
				position,
				info,
				now,
				parked: stand ? (parked?.since ?? null) : undefined,
				satAt,
				note: inList?.note
			},
			held
		);
		// A line still waiting for its value is not held.
		for (const r of built) if (r.value !== '') held.set(r.slot, r);
		return built;
	});
	/** The naming button's title; without a place it says what it waits for. */
	let spotTitle = $derived(
		parked
			? here
				? 'Edit place'
				: 'Name this place'
			: !stand
				? 'Name this place: looking it up'
				: stand.moving
					? 'Name this place: once it is parked'
					: 'Name this place: no parking place known'
	);
	// The follow is already a deviceRefKey, the form the pages take as ?device=.
	let ref = $derived(id);
	// The ref holds a colon, so it goes through URLSearchParams as tripHref does.
	let device = $derived(ref ? `?${new URLSearchParams({ device: ref })}` : '');
	// The insights menu's own entry, so the card names it identically.
	const pulse = INSIGHTS_TOOLS.find((t) => t.href === '/insights')!;
	let actions = $derived([
		...(ref
			? [
					{
						icon: 'play_circle',
						label: 'Replay',
						href: deviceHref('/trip-replay', ref, $pointRouteStats)
					},
					{ icon: 'directions_car', label: 'Drives', href: `/insights/drives${device}` },
					{ icon: pulse.icon, label: pulse.name, href: `${pulse.href}${device}` },
					...($statsAccess
						? [
								{
									icon: 'route',
									label: 'Route analysis',
									href: deviceHref('/insights/route-analysis', ref, $pointRouteStats)
								}
							]
						: [])
				]
			: [])
	]);

	$effect(() => {
		cardNode.set(cardEl ?? null);
		return () => cardNode.set(null);
	});

	// The map's attribution strip lies along the container's bottom edge: the card
	// clears it, wherever MapLibre puts it (it grows when expanded).
	let attribH = $state(0);
	$effect(() => {
		if (!open || !wrapEl) return;
		const map = wrapEl.parentElement;
		const attrib = map?.querySelector('.maplibregl-ctrl-attrib');
		if (!map || !attrib) {
			attribH = 0;
			return;
		}
		const measure = () =>
			(attribH = Math.max(
				0,
				Math.round(map.getBoundingClientRect().bottom - attrib.getBoundingClientRect().top)
			));
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(attrib);
		ro.observe(map);
		return () => ro.disconnect();
	});

	// The speed strip across the top of a narrow map; it grows as its chart arrives.
	let topCover = $state(0);
	$effect(() => {
		const strip = $stripNode;
		const map = wrapEl?.parentElement;
		if (!open || !map || !strip) {
			topCover = 0;
			return;
		}
		const measure = () =>
			(topCover = cardCoverTop(map.getBoundingClientRect(), strip.getBoundingClientRect()));
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(strip);
		ro.observe(map);
		return () => ro.disconnect();
	});

	let drag: {
		px: number;
		py: number;
		ox: number;
		oy: number;
		home: DOMRect;
		bounds: DOMRect;
		margin: { left: number; bottom: number };
	} | null = null;

	function grab(e: PointerEvent) {
		if (e.button !== 0 || !cardEl || !wrapEl || (e.target as HTMLElement).closest('button')) return;
		const rect = cardEl.getBoundingClientRect();
		const style = getComputedStyle(cardEl);
		drag = {
			px: e.clientX,
			py: e.clientY,
			ox: off.x,
			oy: off.y,
			// The card's box with no translation.
			home: new DOMRect(rect.left - off.x, rect.top - off.y, rect.width, rect.height),
			bounds: wrapEl.getBoundingClientRect(),
			// Read mid-glide, this is where the card is.
			margin: {
				left: parseFloat(style.marginLeft) || 0,
				bottom: parseFloat(style.marginBottom) || 0
			}
		};
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}
	function move(e: PointerEvent) {
		if (!drag) return;
		pin = drag.margin;
		off = clampOffset(
			{ x: drag.ox + e.clientX - drag.px, y: drag.oy + e.clientY - drag.py },
			drag.home,
			drag.bounds
		);
	}
	function drop() {
		drag = null;
	}
	// Bound here, not as a template handler: the dialog is not a focus stop, and a
	// mouse-only shortcut must not make it one (the × is the keyboard way).
	$effect(() => {
		const el = cardEl;
		if (!el) return;
		el.addEventListener('dblclick', dbl);
		return () => el.removeEventListener('dblclick', dbl);
	});
	function close() {
		cardOpen.close();
	}
	function dbl(e: MouseEvent) {
		e.stopPropagation();
		if ((e.target as HTMLElement).closest('a, button')) return;
		drag = null;
		close();
	}
</script>

{#if open}
	<div
		class="dc-wrap"
		bind:this={wrapEl}
		style:top="{topCover}px"
		style:--dc-floor="{Math.max(bottomInset, attribH)}px"
	>
		<div
			class="dc"
			data-testid="device-card"
			role="dialog"
			aria-label="{name} details"
			bind:this={cardEl}
			use:noticeClear
			style:transform="translate({off.x}px, {off.y}px)"
			style:margin-left={pin && `${pin.left}px`}
			style:margin-bottom={pin && `${pin.bottom}px`}
			class:pinned={pin !== null}
			style:max-height="calc(100% - {FOLLOW_BAND_PX}px)"
		>
			<div
				class="dc-head"
				role="presentation"
				onpointerdown={grab}
				onpointermove={move}
				onpointerup={drop}
				onpointercancel={drop}
			>
				<span class="dc-title">
					<span class="dc-name" title={name}>{name}</span>
					{#if here}
						<span class="dc-here" title="At {here.name}">
							<span class="material-icons">{PLACE_ICONS[here.icon]}</span>
							<span class="dc-cut">{here.name}</span>
						</span>
					{/if}
				</span>
				<button
					type="button"
					class="dc-close"
					title="Stop following (Esc)"
					aria-label="Stop following"
					onclick={() => followDevice.set(null)}
				>
					<span class="material-icons">location_disabled</span>
				</button>
				<button
					type="button"
					class="dc-close"
					title="Close the card (the map keeps following)"
					aria-label="Close the card"
					onclick={close}
				>
					<span class="material-icons">close</span>
				</button>
			</div>
			<div class="dc-mid km-scroll">
				{#if rows.length}
					<table>
						<tbody>
							{#each rows as r (r.slot)}
								<tr data-row={r.key}>
									<th scope="row" title={r.key}><div class="dc-label">{r.label}</div></th>
									<td class:dc-time={r.age} title={r.age ? `${r.value} (${r.age})` : r.value}
										>{r.age ? `${r.value} ` : r.value}{#if r.age}<span class="dc-age"
												>({r.age})</span
											>{/if}</td
									>
								</tr>
							{/each}
						</tbody>
					</table>
				{:else if !position && stand}
					<p class="dc-empty">No position data for this device yet.</p>
				{/if}
				{#if target}
					<div class="dc-share">
						{#if last}
							{@const until =
								last.to === null
									? 'Shared until you stop'
									: `Shared until ${shareTime(last.to, now)}`}
							<div class="dc-shared">
								<button
									type="button"
									class="dc-link"
									title="{until}: show the link"
									data-share="show"
									onclick={() => target && openShare({ ...target, name, share: last })}
								>
									<span class="material-icons">sensors</span>
									<span class="dc-cut">{until}</span>
								</button>
								<button
									type="button"
									class="dc-stop"
									title="Stop sharing"
									data-share="stop"
									onclick={() => void endAll()}>Stop</button
								>
							</div>
						{/if}
						<button
							type="button"
							class="dc-do"
							data-share="new"
							onclick={() => target && openShare({ ...target, name })}
						>
							<span class="material-icons">share</span>Share
						</button>
					</div>
				{/if}
			</div>
			<div class="dc-foot">
				{#each actions as a (a.label)}
					<a href={a.href} title={a.label} aria-label={a.label} data-action={a.label}>
						<span class="material-icons">{a.icon}</span>
					</a>
				{/each}
				{#if ref}
					<a
						href="/settings/devices/{ref}"
						title="Device settings"
						aria-label="Device settings"
						data-action="Device settings"
					>
						<span class="material-icons">settings</span>
					</a>
				{/if}
				<button
					type="button"
					class="dc-place"
					title={spotTitle}
					aria-label={spotTitle}
					data-action="Name this place"
					disabled={!parked}
					onclick={() => parked && void nameSpot(parked.lat, parked.lon)}
				>
					<span class="material-icons">{here ? 'edit_location_alt' : 'add_location_alt'}</span>
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
	/* The area the card may sit in: the map's, above the layout's bottom slot and
	   beside the sidebar column. */
	.dc-wrap {
		position: absolute;
		left: 0;
		right: 0;
		top: 0;
		bottom: var(--dc-floor);
		/* Above the follow-mode gauges (500) that sit bottom right. */
		z-index: 600;
		display: flex;
		justify-content: center;
		align-items: flex-end;
		padding: 0 8px 8px;
		box-sizing: border-box;
		pointer-events: none;
	}
	/* The foot stays at the panel's 30px; only a credit line taller than that lifts it. The card
	   is placed by its margins: centred (360px wide), or, with the gauges up, at the column and
	   above the scale (MapShell: foot at 30px, 22px high, then a 10px gap). */
	@media (min-width: 1024px) {
		.dc-wrap {
			left: var(--km-column, 0px);
			justify-content: flex-start;
			padding: 0 10px max(30px - var(--dc-floor), 4px);
		}
		.dc {
			margin-left: max(var(--km-scale-room, 0px), calc(50% - 180px - var(--km-panel-gone, 0px)));
			transition:
				margin-left var(--map-glide) ease,
				margin-bottom var(--map-glide) ease;
		}
		:global(.map-container:has(> .gauges.live)) .dc {
			margin-left: 0;
			margin-bottom: calc(max(62px - var(--dc-floor), 4px) - max(30px - var(--dc-floor), 4px));
		}
		.dc.pinned {
			transition: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.dc {
			transition: none;
		}
	}
	.dc {
		pointer-events: auto;
		width: 100%;
		max-width: 360px;
		display: flex;
		flex-direction: column;
		background: var(--km-surface-sunk);
		color: var(--km-text);
		border: 1px solid var(--km-divider);
		border-radius: 8px;
		box-shadow: 0 4px 16px var(--km-shadow-50);
		overflow: hidden;
	}
	.dc-head {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 6px 6px 12px;
		background: var(--km-surface);
		border-bottom: 1px solid var(--km-divider);
		cursor: grab;
		touch-action: none;
		user-select: none;
	}
	.dc-head:active {
		cursor: grabbing;
	}
	.dc-title {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.dc-name {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 14px;
		font-weight: 600;
	}
	/* Gives way long before the device's name does. */
	.dc-here {
		display: flex;
		flex: 0 100000 auto;
		align-items: center;
		gap: 4px;
		min-width: 0;
		overflow: hidden;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.dc-cut {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.dc-here .material-icons {
		font-size: 14px;
	}
	.dc-share {
		display: flex;
		gap: 6px;
		padding: 6px;
		border-top: 1px solid var(--km-divider);
	}
	.dc-share button {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		min-height: 36px;
		padding: 0 10px;
		border: 1px solid var(--km-border-strong);
		border-radius: 6px;
		background: var(--km-surface-raised);
		color: var(--km-text);
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}
	.dc-share .material-icons {
		font-size: 18px;
	}
	.dc-share .dc-do {
		flex: 1;
	}
	/* Beside an own share it takes its words' width: the end time needs the rest. */
	.dc-share .dc-shared + .dc-do {
		flex: none;
	}
	/* One frame, two targets: the text shows the link, only Stop ends it. */
	.dc-shared {
		display: flex;
		flex: 1;
		min-width: 0;
		border: 1px solid var(--km-accent);
		border-radius: 6px;
		overflow: hidden;
	}
	/* Less the frame's two pixels: as high as Share. */
	.dc-share .dc-shared button {
		min-height: 34px;
		border: 0;
		border-radius: 0;
	}
	.dc-share .dc-link {
		flex: 1;
		justify-content: flex-start;
		min-width: 0;
		padding: 0 6px;
		text-align: left;
	}
	.dc-share .dc-stop {
		flex: none;
		justify-content: center;
		padding: 0 8px;
		min-width: 48px;
		border-left: 1px solid var(--km-divider);
		color: var(--km-danger);
	}
	.dc-close,
	.dc-foot button,
	.dc-foot a {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 32px;
		height: 32px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--km-text-4);
		cursor: pointer;
		text-decoration: none;
	}
	/* Apart from the pages of this app, at the foot's other end. */
	.dc-foot .dc-place {
		margin-left: auto;
	}
	.dc-foot button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.dc-close:hover,
	.dc-foot button:enabled:hover,
	.dc-foot a:hover {
		background: var(--km-tint-10);
		color: var(--km-text-strong);
	}
	.dc-close .material-icons,
	.dc-foot .material-icons {
		font-size: 20px;
	}
	.dc-mid {
		flex: 0 1 auto;
		overflow-y: auto;
		min-height: 0;
		padding-top: 4px;
	}
	.dc-head,
	.dc-foot {
		flex: none;
	}
	/* Fixed: the columns do not follow the values, and a picture of the page (it
	   copies computed widths) comes out as the screen does. */
	table {
		width: 100%;
		table-layout: fixed;
		border-collapse: collapse;
		font-size: 13px;
	}
	th,
	td {
		padding: 4px 12px;
		vertical-align: top;
		text-align: left;
	}
	/* The label column holds the longest known label, the value takes the rest. */
	th {
		width: calc(8em + 24px);
		font-weight: 400;
		color: var(--km-text-muted);
	}
	/* max-content keeps a known label on one line; a long raw key wraps. */
	.dc-label {
		width: max-content;
		max-width: 8em;
		overflow-wrap: anywhere;
	}
	/* One line whatever the value. */
	td {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.dc-time {
		font-variant-numeric: tabular-nums;
	}
	/* The age counts every second: it holds the width of the longest one, unseen
	   behind it, so the cut stays where it is. */
	.dc-age {
		display: inline-block;
		white-space: nowrap;
	}
	/* Before, not after: an inline-block sits on the baseline of its last line. */
	.dc-age::before {
		content: '(59m ago)';
		display: block;
		height: 0;
		visibility: hidden;
	}
	.dc-empty {
		margin: 0;
		padding: 8px 12px;
		font-size: 13px;
		color: var(--km-text-muted);
	}
	.dc-foot {
		display: flex;
		gap: 2px;
		padding: 4px 6px;
		border-top: 1px solid var(--km-divider);
	}
</style>
