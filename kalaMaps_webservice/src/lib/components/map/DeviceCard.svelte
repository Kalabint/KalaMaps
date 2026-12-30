<!--
  The selected device's card on /map, after Traccar's StatusCard: a floating
  card with the device's name, its position items (the positionItems pref) and
  the actions. "Selected" is the camera follow (followDevice), set from a live
  marker or a list row; the card is a view of it.

  The card opens only on a user selection: a click on a live marker or a list
  row goes through selectDevice (cardDismissed.ts): it follows and shows the card. A follow set by code
  (/insights/live-delta picking a device to follow) leaves it closed.
  Close hides the card only: the follow goes on until the device is clicked
  again (that click shows the card; clicking with the card open clears the follow). A change of page closes it and keeps the follow (the protected layout);
  any change of the follow closes it too, and a click shows it again at its
  home place; clearing the follow removes it. A full page
  reload forgets.

  Placement: bottom centre of the map on a phone; on a desktop bottom left, beside
  the sidebar column (--km-column), its foot level with the panel's, whatever the
  card holds. `bottomInset` is how far the layout's bottom slot reaches up over
  the map (phone: the menu and the drive card); the wrapper stops above it, and
  only the card itself takes pointer events, so the markers stay clickable.
  A double click anywhere on the card closes it, like the × (and never reaches
  the map, so no zoom); on the action links and buttons it only stops there, so
  a navigation is not doubled by a close.
  Dragged by its header with plain pointer events, kept inside that wrapper.

  The gear unfolds "For you" (colour, icon, main device, tracks when the map
  opens: the user's own preferences). It stands above the button row: the card
  hangs from its foot, so it grows upwards and the gear stays under the finger.
  The rows give way first. Its last line swaps it, at the same height, for the
  choice of rows: the common one (positionItems) or this device's own.

  The first picture is the last shape: what an answer fills in has its place
  from the start (parked since, the naming button, the place's name in the
  head), own shares are read before a card asks, and every line stays one line.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { noticeClear } from '$lib/notices/place';
	import { LiveData, deviceCategories, followDevice } from '$lib/stores/shared';
	import { cardNode, cardOpen, stripNode } from '$lib/stores/cardDismissed';
	import { deviceInfo } from '$lib/stores/deviceInfo';
	import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
	import { deviceHref } from '$lib/utils/urlState';
	import { apiFetch } from '$lib/utils/settingsPage';
	import { deviceCss, setOwnColors, swatches, type Swatch } from '$lib/utils/deviceColor';
	import { DEVICE_ICONS, categoryIcon, withLook, type DeviceLook } from '$lib/utils/deviceLooks';
	import { pointRouteStats } from '$lib/stores/pointRoute';
	import {
		DEFAULT_POSITION_ITEMS,
		deviceCardKeys,
		USER_PREFS_DEFAULTS,
		type UserPrefs
	} from '$lib/userPrefs';
	import { buildCardRows, positionItemList, togglePositionItem } from '$lib/utils/deviceCardRows';
	import { ParkedWatch, type Parked } from '$lib/utils/parked';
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
		devices?: { serverId: string; deviceId?: number; id?: number; name?: string }[];
		prefs?: UserPrefs;
		bottomInset?: number;
		/** The card's element while it is open. */
		card?: HTMLDivElement | null;
	} = $props();

	const CLOCK_TICK_MS = 1000;

	let off = $state({ x: 0, y: 0 });
	let now = $state(Date.now());
	let wrapEl = $state<HTMLDivElement>();

	// The card opens at home every time: a drag lasts as long as the card is up.
	$effect(() => {
		void $followDevice;
		void $cardOpen;
		off = { x: 0, y: 0 };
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

	let name = $derived.by(() => {
		if (id === null) return '';
		const listed = devices.find(
			(d) => deviceRefKey({ serverId: d.serverId, deviceId: (d.deviceId ?? d.id)! }) === id
		);
		return (
			listed?.name ?? $LiveData.devices[id]?.name ?? `Device ${parseDeviceRefKey(id)?.deviceId}`
		);
	});
	let position = $derived(id === null ? undefined : $LiveData.positions[id]);
	let info = $derived(id === null ? null : ($deviceInfo.byDevice[id] ?? null));

	// Since when it stands (ParkedWatch: asked as the card opens and as the device
	// comes to rest, not per fix). An answer is read only under its own device.
	let answer = $state.raw<{ key: string; parked: Parked | null; moving: boolean } | null>(null);
	let stand = $derived(answer && answer.key === id ? answer : null);
	let parked = $derived(stand?.parked ?? null);
	let watch: ParkedWatch | null = null;
	$effect(() => {
		answer = null;
		if (!open || id === null) return;
		const key = id;
		const w = (watch = new ParkedWatch(key, (p, moving) => (answer = { key, parked: p, moving })));
		w.ask();
		return () => {
			w.stop();
			watch = null;
		};
	});
	// After the effect above, so that the watch of a new selection sees its position.
	$effect(() => {
		const at = position;
		watch?.see(at, now);
	});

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

	// ── For you: the user's own preferences of this device ──
	/** The device whose part is unfolded; another device or a closed card folds it. */
	let youFor = $state<string | null>(null);
	let you = $derived(open && youFor === id);
	$effect(() => {
		if (!open || youFor !== id) youFor = null;
	});

	/** Chosen and not yet read back, so that a second tap builds on the first. */
	let draft = $state.raw<Partial<Pick<UserPrefs, 'deviceLooks' | 'mainDevice' | 'positionItems'>>>(
		{}
	);
	let mine = $derived({ ...prefs, ...draft });
	let look = $derived(id === null ? {} : (mine.deviceLooks[id] ?? {}));
	let unsaved = 0;
	let saving = Promise.resolve();
	/** One write at a time, in the order tapped; apiFetch reads the page's data again. */
	function save(patch: typeof draft): void {
		draft = { ...draft, ...patch };
		unsaved++;
		saving = saving.then(async () => {
			try {
				await apiFetch('PUT', '/api/user/prefs', patch);
			} catch {
				// Not stored: the switch goes back to what is.
			}
			if (--unsaved === 0) draft = {};
		});
	}
	function setLook(change: Partial<DeviceLook>): void {
		if (id !== null) save({ deviceLooks: withLook(mine.deviceLooks, id, change) });
	}

	let dot = $derived.by(() => {
		if (!you || !target) return '';
		setOwnColors(mine.deviceLooks);
		return deviceCss(target);
	});
	let choices = $derived.by(() => {
		if (!you || !target) return [];
		void devices; // their order gives the automatic colour
		return swatches(target, look.color);
	});
	const chosen = (s: Swatch) => (look.color === undefined ? s.auto : s.slot === look.color);

	let autoIcon = $derived(
		categoryIcon(
			id === null
				? null
				: ($LiveData.devices[id]?.category ?? $deviceCategories[id] ?? info?.category)
		)
	);
	let icon = $derived(look.icon ?? autoIcon);
	/** The row of icons scrolls: it opens with the chosen one in view. */
	function showChosen(node: HTMLElement) {
		const at = node.querySelector<HTMLElement>('[aria-checked=true]');
		if (at) node.scrollLeft = at.offsetLeft - (node.clientWidth - at.offsetWidth) / 2;
	}

	let switches = $derived([
		{
			icon: 'star',
			label: 'Main device',
			on: mine.mainDevice === id,
			flip: () => save({ mainDevice: mine.mainDevice === id ? null : id })
		},
		{
			icon: 'map',
			label: 'Show tracks when the map opens',
			title: 'Ticks this device in the list when the map opens',
			on: look.atStart !== false,
			flip: () => setLook({ atStart: look.atStart === false ? undefined : false })
		}
	]);

	// ── Values on this card ──
	let shownKeys = $derived(deviceCardKeys(mine, id));
	let ownList = $derived(look.positionItems !== undefined);
	/** The list's lines, sorted as it opens so that none moves under the finger; null = shut. */
	let listed = $state.raw<{ key: string; label: string }[] | null>(null);
	/** The height of the part the list stands in for. */
	let listHeight = $state(0);
	let youEl = $state<HTMLDivElement>();
	$effect(() => {
		if (!you) listed = null;
	});
	function openValues(): void {
		listHeight = youEl?.offsetHeight ?? 0;
		// The common list's raw keys too: "All devices" brings them back.
		const all = positionItemList([...shownKeys, ...deviceCardKeys(mine, null)]);
		listed = [
			...shownKeys.map((key) => all.find((i) => i.key === key)!),
			...all.filter((i) => !shownKeys.includes(i.key))
		];
	}
	function choose(keys: string[]): void {
		const positionItems = keys.join(',');
		if (ownList) setLook({ positionItems });
		else save({ positionItems });
		void keepInside();
	}
	function scope(own: boolean): void {
		if (own === ownList) return;
		setLook({ positionItems: own ? shownKeys.join(',') : undefined });
		void keepInside();
	}
	function restore(): void {
		save({ positionItems: '' });
		void keepInside();
	}

	// A card dragged up has no room above it to grow into.
	async function keepInside(): Promise<void> {
		await tick();
		if (!cardEl || !wrapEl) return;
		const rect = cardEl.getBoundingClientRect();
		const over = wrapEl.getBoundingClientRect().top - rect.top;
		if (over > 0) off = { x: off.x, y: off.y + over };
	}
	function unfold(): void {
		youFor = you ? null : id;
		void keepInside();
	}

	/** Rows this device has shown: a fix without the reading does not take one away. */
	let held = $derived.by(() => {
		void id;
		return new Set<string>();
	});
	let reading = $derived({
		position,
		info,
		now,
		parked: parked
			? parked.since
			: stand
				? stand.moving
					? ('driving' as const)
					: null
				: undefined,
		satAt
	});
	let rows = $derived.by(() => {
		const built = buildCardRows(shownKeys, reading, held);
		for (const r of built) held.add(r.key);
		return built;
	});
	/** What the device reports right now, for the list's lines. */
	let reports = $derived.by(() => {
		const keys = (listed ?? []).map((i) => i.key);
		return new Map(
			buildCardRows(keys, reading).map((r) => [r.key, r.age ? `${r.value} (${r.age})` : r.value])
		);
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
	} | null = null;

	function grab(e: PointerEvent) {
		if (e.button !== 0 || !cardEl || !wrapEl || (e.target as HTMLElement).closest('button')) return;
		const rect = cardEl.getBoundingClientRect();
		drag = {
			px: e.clientX,
			py: e.clientY,
			ox: off.x,
			oy: off.y,
			// The card's box with no translation.
			home: new DOMRect(rect.left - off.x, rect.top - off.y, rect.width, rect.height),
			bounds: wrapEl.getBoundingClientRect()
		};
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}
	function move(e: PointerEvent) {
		if (!drag) return;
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
				{#if dot}<span class="dc-dot" style:background={dot}></span>{/if}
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
							{#each rows as r (r.key)}
								<tr data-row={r.key}>
									<th scope="row"><div class="dc-label">{r.label}</div></th>
									<td class:dc-time={r.age} title={r.age ? `${r.value} (${r.age})` : r.value}
										>{r.age ? `${r.value} ` : r.value}{#if r.age}<span class="dc-age"
												>({r.age})</span
											>{/if}</td
									>
								</tr>
							{/each}
						</tbody>
					</table>
				{:else}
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
			{#if you && listed}
				<div class="dc-values" data-testid="device-values" style:height="{listHeight}px">
					<div class="dc-values-head">
						<button
							type="button"
							class="dc-back"
							title="Back"
							aria-label="Back"
							onclick={() => (listed = null)}
						>
							<span class="material-icons">arrow_back</span>
						</button>
						<div class="dc-scope" role="radiogroup" aria-label="Values on this card, for">
							<button
								type="button"
								role="radio"
								aria-checked={!ownList}
								onclick={() => scope(false)}>All devices</button
							>
							<button type="button" role="radio" aria-checked={ownList} onclick={() => scope(true)}
								>This device</button
							>
						</div>
						{#if !ownList && shownKeys.join() !== DEFAULT_POSITION_ITEMS}
							<button type="button" class="dc-default" onclick={restore}>Default</button>
						{/if}
					</div>
					<div class="dc-values-list km-scroll">
						{#each listed as v (v.key)}
							{@const on = shownKeys.includes(v.key)}
							{@const only = on && shownKeys.length === 1}
							{@const report = reports.get(v.key) || '–'}
							<button
								type="button"
								class="dc-row"
								role="switch"
								aria-checked={on}
								aria-disabled={only}
								data-value={v.key}
								title={only
									? 'The last value stays on: with none, the card shows the default'
									: `${v.label}: ${report}`}
								onclick={() => !only && choose(togglePositionItem(shownKeys, v.key))}
							>
								<span class="dc-row-text">
									<span class="dc-cut">{v.label}</span>
									<span class="dc-cut dc-report">{report}</span>
								</span>
								<span class="dc-switch"></span>
							</button>
						{/each}
					</div>
				</div>
			{:else if you}
				<div class="dc-you km-scroll" data-testid="device-you" bind:this={youEl}>
					<p class="dc-you-head">For you</p>
					<div class="dc-swatches" role="radiogroup" aria-label="Colour">
						{#each choices as s, i (i)}
							<button
								type="button"
								role="radio"
								aria-checked={chosen(s)}
								aria-label={s.auto ? 'Automatic colour' : `Colour ${i + 1}`}
								data-colour={s.auto ? 'auto' : s.slot}
								onclick={() => setLook({ color: s.auto ? undefined : s.slot! })}
							>
								<span class="dc-swatch" style:background={s.css}>
									{#if chosen(s)}<span class="material-icons">check</span>{/if}
								</span>
								<span class="dc-auto">{s.auto ? 'auto' : ''}</span>
							</button>
						{/each}
					</div>
					<div class="dc-icons km-scroll" role="radiogroup" aria-label="Icon" use:showChosen>
						{#each DEVICE_ICONS as g (g)}
							<button
								type="button"
								role="radio"
								aria-checked={g === icon}
								aria-label={g.replaceAll('_', ' ')}
								data-icon={g}
								onclick={() => setLook({ icon: g === autoIcon ? undefined : g })}
							>
								<span class="material-icons">{g}</span>
							</button>
						{/each}
					</div>
					{#each switches as s (s.label)}
						<button
							type="button"
							class="dc-row"
							role="switch"
							title={s.title}
							aria-checked={s.on}
							onclick={s.flip}
						>
							<span class="material-icons">{s.icon}</span>
							<span class="dc-row-text">{s.label}</span>
							<span class="dc-switch"></span>
						</button>
					{/each}
					<button type="button" class="dc-row dc-more" onclick={openValues}>
						<span class="material-icons">list</span>
						<span class="dc-row-text">Values on this card</span>
						<span class="material-icons">chevron_right</span>
					</button>
				</div>
			{/if}
			<div class="dc-foot">
				{#each actions as a (a.label)}
					<a href={a.href} title={a.label} aria-label={a.label} data-action={a.label}>
						<span class="material-icons">{a.icon}</span>
					</a>
				{/each}
				<button
					type="button"
					class="dc-gear"
					title="Device settings"
					aria-label="Device settings"
					aria-expanded={you}
					data-action="Device settings"
					onclick={unfold}
				>
					<span class="material-icons">settings</span>
				</button>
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
	/* The foot stays at the panel's 30px; only a credit line taller than that lifts it. */
	@media (min-width: 1024px) {
		.dc-wrap {
			left: var(--km-column, 0px);
			justify-content: flex-start;
			padding: 0 10px max(30px - var(--dc-floor), 4px);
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
	/* The rows give way long before "For you" does. */
	.dc-mid {
		flex: 0 10000 auto;
		overflow-y: auto;
		min-height: 0;
		padding-top: 4px;
	}
	.dc-head,
	.dc-foot {
		flex: none;
	}
	.dc-dot {
		flex: none;
		width: 10px;
		height: 10px;
		border-radius: 50%;
	}
	.dc-foot .dc-gear[aria-expanded='true'] {
		background: var(--km-accent);
		color: var(--km-on-accent);
	}
	.dc-you {
		flex: 0 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: 6px 12px 0;
		border-top: 1px solid var(--km-divider);
		font-size: 13px;
	}
	.dc-you button,
	.dc-values button {
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	.dc-you-head {
		margin: 0 0 6px;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.dc-swatches {
		display: flex;
		justify-content: space-between;
	}
	.dc-you .dc-swatches button {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: center;
		min-width: 0;
		padding: 2px 0 0;
	}
	.dc-swatch {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		border-radius: 50%;
	}
	[aria-checked='true'] > .dc-swatch {
		box-shadow:
			0 0 0 2px var(--km-surface-sunk),
			0 0 0 4px var(--km-text-strong);
	}
	.dc-swatch .material-icons {
		font-size: 18px;
		/* theme-lint: data colour (the tick on a device's colour) */
		color: #111;
	}
	.dc-auto {
		height: 15px;
		font-size: 11px;
		color: var(--km-text-muted);
	}
	.dc-icons {
		display: flex;
		position: relative;
		overflow-x: auto;
		gap: 4px;
		padding: 4px 0;
	}
	.dc-you .dc-icons button {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: center;
		/* Narrow enough that the next icon peeks in on a phone: the row scrolls. */
		width: 34px;
		height: 36px;
		border: 1px solid transparent;
		border-radius: 6px;
		color: var(--km-text-4);
	}
	.dc-you .dc-icons button[aria-checked='true'] {
		border-color: var(--km-accent);
		background: var(--km-tint-10);
		color: var(--km-text-strong);
	}
	.dc-icons .material-icons {
		font-size: 20px;
	}
	.dc-you .dc-row,
	.dc-values .dc-row {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		min-height: 40px;
		padding: 0;
		text-align: left;
	}
	.dc-row .material-icons {
		font-size: 18px;
		color: var(--km-text-muted);
	}
	.dc-row-text {
		flex: 1;
		min-width: 0;
	}
	.dc-switch {
		position: relative;
		flex: none;
		width: 34px;
		height: 20px;
		border-radius: 10px;
		background: var(--km-border-strong);
	}
	.dc-switch::after {
		content: '';
		position: absolute;
		top: 2px;
		left: 2px;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: var(--km-on-accent);
	}
	[aria-checked='true'] > .dc-switch {
		background: var(--km-accent);
	}
	[aria-checked='true'] > .dc-switch::after {
		left: 16px;
	}
	.dc-you .dc-more {
		border-top: 1px solid var(--km-divider);
	}
	.dc-values {
		display: flex;
		box-sizing: border-box;
		flex: 0 1 auto;
		flex-direction: column;
		min-height: 0;
		border-top: 1px solid var(--km-divider);
		font-size: 13px;
	}
	/* One height with and without "Default": no line below it moves. */
	.dc-values-head {
		display: flex;
		flex: none;
		align-items: center;
		gap: 6px;
		height: 44px;
		padding: 0 6px;
		border-bottom: 1px solid var(--km-divider);
	}
	.dc-values .dc-back {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 32px;
		height: 32px;
		padding: 0;
	}
	.dc-back .material-icons {
		font-size: 20px;
	}
	.dc-scope {
		display: flex;
		flex: 1;
		min-width: 0;
		border: 1px solid var(--km-border-strong);
		border-radius: 6px;
		overflow: hidden;
	}
	.dc-values .dc-scope button {
		flex: 1;
		min-height: 32px;
		padding: 0 4px;
		white-space: nowrap;
	}
	.dc-values .dc-scope button[aria-checked='true'] {
		background: var(--km-accent);
		color: var(--km-on-accent);
		font-weight: 600;
	}
	.dc-values .dc-default {
		flex: none;
		min-height: 32px;
		padding: 0 4px;
		font-weight: 600;
		color: var(--km-accent);
	}
	.dc-values-list {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
	}
	.dc-values .dc-row {
		padding: 2px 12px;
	}
	.dc-values .dc-row[aria-disabled='true'] {
		cursor: default;
	}
	[aria-disabled='true'] > .dc-switch {
		opacity: 0.5;
	}
	.dc-row-text .dc-cut {
		display: block;
	}
	.dc-report {
		font-size: 12px;
		color: var(--km-text-muted);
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
