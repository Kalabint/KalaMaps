<!--
  The one device selection of the app's pages: the track range above the device
  list, over the shared selectedDevices. The search row's tick takes the rows
  shown; a row click follows its device, or picks it (onpick), where the
  selected rows wear the followed highlight. With `open` set the list is a step
  of the page's column: one line names the selection and folds the list, which
  then sizes to its rows instead of scrolling itself. With `picked` the page is
  of one device: no ticks, and the closed line carries its main-device star.
-->
<script lang="ts" module>
	import { setOwnColors } from '$lib/utils/deviceColor';
	import { deviceRefKey, parseDeviceRefKey, type DeviceRef } from '$lib/deviceRef';
	import type { UserPrefs } from '$lib/userPrefs';

	/**
	 * The devices a page lists, from the user's whole list: without the disabled ones
	 * while the hideDisabledDevices pref is on. disabledCount is how many there are to
	 * hide, the pref on or off; a device the user hid is not one of them.
	 */
	export function listDevices<T extends { serverId: string; id: number; disabled: boolean }>(
		all: T[],
		prefs: UserPrefs
	): { devices: T[]; disabledCount: number } {
		setOwnColors(prefs.deviceLooks);
		const own = (d: T) =>
			prefs.deviceLooks[deviceRefKey({ serverId: d.serverId, deviceId: d.id })]?.hidden;
		return {
			devices: all.filter((d) => !prefs.hideDisabledDevices || !d.disabled),
			disabledCount: all.filter((d) => d.disabled && !own(d)).length
		};
	}
</script>

<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import { searchDevices } from '$lib/utils/deviceSearch';
	import DeviceSearchRow from '$lib/components/DeviceSearchRow.svelte';
	import DemoData from '$lib/components/DemoData.svelte';
	import TrackRange from '$lib/components/insights/TrackRange.svelte';
	import FoldLine from '$lib/components/insights/FoldLine.svelte';
	import { deviceCss } from '$lib/utils/deviceColor';
	import { followDevice } from '$lib/stores/shared';
	import { selectDevice } from '$lib/stores/cardDismissed';
	import { selectedDevices, selectedDeviceKeys } from '$lib/stores/devices';
	import { deviceInfo, loadDeviceDetails } from '$lib/stores/deviceInfo';
	import { apiFetch } from '$lib/utils/settingsPage';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import type { DeviceDetail } from '$lib/types';
	import { statusColor, statusText } from '$lib/utils/deviceStatus';
	import { followedRowKey, scrollRowIntoView } from '$lib/utils/deviceListScroll';

	/** The track range, the page's; unused without showRange. */
	export let t_start: Date = new Date();
	export let t_end: Date = new Date();
	/** The page's list (listDevices): FrontendDevice, serverId + id. */
	export let devices: {
		serverId: string;
		deviceId?: number;
		id?: number;
		name?: string;
		uniqueId?: string;
		disabled?: boolean;
		category?: string;
		model?: string;
		phone?: string;
		contact?: string;
	}[] = [];
	// serverId -> display name, for the per-server group headers.
	export let serverNames: Record<string, string> = {};
	/** The viewer's own UI preferences; the rows read the device-row keys off it. */
	export let prefs: UserPrefs = USER_PREFS_DEFAULTS;
	/** How many devices the hideDisabledDevices pref can hide; >0 renders its box. */
	export let disabledCount = 0;
	/**
	 * The box was ticked and saved: `off` (deviceRefKey) left the list, `next` is the
	 * listed device to show in place of one of them, the main device first. For what a
	 * page holds itself; the shared selection and follow are the layout's to drop.
	 */
	export let onhide: ((off: Set<string>, next: DeviceRef | null) => void) | null = null;
	/** A row click picks its device here instead of following it (Replay). */
	export let onpick: ((ref: DeviceRef) => void) | null = null;
	/**
	 * Unset: the list fills the panel and scrolls itself (/map, Route analysis).
	 * Set: a FoldLine naming the selection opens and folds it, and the page's
	 * column does the scrolling (Replay).
	 */
	export let open: boolean | undefined = undefined;
	/** False when the host already shows the date range above this panel (MapWorkspace). */
	export let showRange = true;
	/**
	 * The one device of a page that takes no more (deviceRefKey, null: none yet),
	 * in place of the shared selection; a row then picks through onpick.
	 */
	export let picked: string | null | undefined = undefined;
	let query = '';

	$: single = picked !== undefined;
	$: chosen = !single
		? $selectedDevices
		: [picked ? parseDeviceRefKey(picked) : null].filter((r) => r !== null);
	$: chosenKeys = new Set(chosen.map(deviceRefKey));

	/** The selection in one line: the device's name, or how many. */
	$: foldText =
		chosen.length === 0
			? 'No device selected'
			: chosen.length === 1
				? nameOf(chosen[0])
				: `${chosen.length} devices`;
	function nameOf(ref: DeviceRef): string {
		const d = devices.find((x) => x.serverId === ref.serverId && getDeviceId(x) === ref.deviceId);
		return d?.name ?? `Device ${ref.deviceId}`;
	}

	// Row detail (status/battery/the configurable field): a snapshot the WS then patches.
	onMount(() => void loadDeviceDetails());

	const getDeviceId = (d: { deviceId?: number; id?: number }): number =>
		(d.deviceId ?? d.id) as number;
	const getDeviceRef = (d: { serverId: string; deviceId?: number; id?: number }): DeviceRef => ({
		serverId: d.serverId,
		deviceId: getDeviceId(d)
	});

	type Dev = (typeof devices)[number];
	// Devices grouped under their server, each group sorted under its display label.
	$: q = query.trim();
	$: shown = searchDevices(devices, query);
	// Coverage-off devices have no checkbox to tick, so the master leaves them out.
	$: tickable = shown.filter((d) => !d.disabled);
	$: tickableKeys = new Set(tickable.map((d) => deviceRefKey(getDeviceRef(d))));
	$: shownKeys = new Set(shown.map((d) => deviceRefKey(getDeviceRef(d))));
	$: nShownOn = [...tickableKeys].filter((k) => $selectedDeviceKeys.has(k)).length;
	$: allShown = tickable.length > 0 && nShownOn === tickable.length;
	$: someShown = nShownOn > 0;
	/** Ticks every tickable device shown, or unticks all shown (a coverage-off one too) when they already are; hidden ones keep their state. */
	function toggleShown(): void {
		const keep = $selectedDevices.filter((r) => !shownKeys.has(deviceRefKey(r)));
		selectedDevices.setAll(allShown ? keep : [...keep, ...tickable.map(getDeviceRef)]);
	}
	$: groups = grouped(shown, serverNames);
	function grouped(list: Dev[], names: Record<string, string>) {
		const m = new Map<string, Dev[]>();
		for (const d of list) m.set(d.serverId, [...(m.get(d.serverId) ?? []), d]);
		return [...m.entries()]
			.map(([serverId, devs]) => ({ serverId, label: names[serverId] || serverId, devices: devs }))
			.sort((a, b) => a.label.localeCompare(b.label));
	}

	// The closed line's arrow keys step through the list's order, search or not.
	const STEPS: Record<string, number> = {
		ArrowUp: -1,
		ArrowLeft: -1,
		ArrowDown: 1,
		ArrowRight: 1
	};
	function stepKey(e: KeyboardEvent): void {
		const by = STEPS[e.key];
		if (!by || e.altKey || e.ctrlKey || e.metaKey) return;
		e.preventDefault();
		const all = grouped(devices, serverNames).flatMap((g) => g.devices);
		const at = all.findIndex((d) => deviceRefKey(getDeviceRef(d)) === picked);
		const next = at < 0 ? undefined : all[at + by];
		if (next) onpick?.(getDeviceRef(next));
	}

	// The prefs', and after a save the saved one without waiting for the reload.
	let mainKey: string | null = null;
	$: takeMain(prefs.mainDevice);
	function takeMain(key: string | null): void {
		mainKey = key;
	}
	async function toggleMain() {
		const next = mainKey === picked ? null : (picked ?? null);
		try {
			// Reloads the page data too, so the next page sees the same main device.
			const { ok } = await apiFetch('PUT', '/api/user/prefs', { mainDevice: next });
			if (ok) mainKey = next;
		} catch {
			/* not saved: the star stays as it is */
		}
	}

	// The prefs', and the box's own until the save is through.
	let hide = false;
	$: takeHide(prefs.hideDisabledDevices);
	function takeHide(on: boolean): void {
		hide = on;
	}
	async function saveHide() {
		const want = hide;
		// Read before the save: its reload takes the disabled ones out of `devices`.
		const listed = grouped(devices, serverNames).flatMap((g) => g.devices);
		const off = new Set(listed.filter((d) => d.disabled).map((d) => deviceRefKey(getDeviceRef(d))));
		const left = listed.filter((d) => !d.disabled).map(getDeviceRef);
		const next = left.find((r) => deviceRefKey(r) === mainKey) ?? left[0] ?? null;
		let ok = false;
		try {
			({ ok } = await apiFetch('PUT', '/api/user/prefs', { hideDisabledDevices: want }));
		} catch {
			/* not saved */
		}
		if (!ok) hide = !want;
		else if (want) onhide?.(off, next);
	}

	/** Follows the row's own (server, id): the same id on two servers is two devices. */
	function toggleFollow(key: string) {
		selectDevice(key, window.location.pathname);
	}
	const rowClick = (d: Dev) =>
		onpick ? onpick(getDeviceRef(d)) : toggleFollow(deviceRefKey(getDeviceRef(d)));

	$: currentFollowedDeviceId = $followDevice;

	// A device becoming followed (marker or row) scrolls its row into view. The panel
	// is not mounted while closed, so on a phone this runs when it is next opened.
	// Tied to the follow and the list element only: typing in the search never moves it.
	let listEl: HTMLDivElement | undefined;
	$: if (listEl) void showFollowed(currentFollowedDeviceId);
	async function showFollowed(followed: string | null) {
		await tick();
		scrollRowIntoView(listEl, followedRowKey(shown, followed));
	}

	// --- Row detail (status / battery / the configurable field) -----------------
	// Live detail is keyed by deviceRefKey, so a device only ever reads its own server's.
	// The store value is passed IN, not read from the closure: the template must
	// reference $deviceInfo itself, or the rows never re-render when it updates.
	type DeviceInfoState = { serverId: string | null; byDevice: Record<string, DeviceDetail> };
	function infoFor(dev: Dev, state: DeviceInfoState): DeviceDetail | null {
		return state.byDevice[deviceRefKey(getDeviceRef(dev))] ?? null;
	}

	/** The followed row: the follow is a deviceRefKey, so only that server's row wears it. */
	function isFollowed(dev: Dev, followed: string | null): boolean {
		return followed !== null && followed === deviceRefKey(getDeviceRef(dev));
	}

	const MINUTE_MS = 60_000;

	/**
	 * Relative readings change at minute granularity at the finest, so a wake a minute
	 * refreshes every one of them.
	 *
	 * Consumers still take `now` as an argument rather than calling Date.now(): that is
	 * what makes Svelte treat it as a dependency, so the rows re-render on the tick.
	 */
	let nowMs = Date.now();
	let tickId: ReturnType<typeof setInterval> | undefined;

	if (browser) {
		tickId = setInterval(() => (nowMs = Date.now()), MINUTE_MS);
	}
	onDestroy(() => clearInterval(tickId));

	/** The user's chosen field, when the device actually reports it. */
	function secondaryText(info: DeviceDetail | null, dev: Dev): string {
		const field = prefs.deviceSecondary;
		if (field === 'none') return '';
		// uniqueId is known locally (km_devices) too, so it survives a missing snapshot.
		if (field === 'uniqueId') return info?.uniqueId ?? dev.uniqueId ?? '';
		return dev[field] ?? '';
	}

	// --- Power readout ----------------------------------------------------------
	// Two device kinds, one column: a phone reports a percent, a hardwired/OBD
	// tracker reports its SUPPLY voltage — which is the vehicle's lead battery, so
	// it gets the lead-acid glyph and a voltage reading instead of a percent.
	interface PowerReadout {
		/** cell = the device's own battery, lead = the vehicle's. */
		kind: 'cell' | 'lead';
		/** 0..100, how full the glyph is drawn. */
		fill: number;
		label: string;
		state: 'ok' | 'warn' | 'low';
		charging: boolean;
	}

	const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

	function powerReadout(info: DeviceDetail | null): PowerReadout | null {
		if (!info) return null;
		if (info.supplyVolts !== null) {
			const v = info.supplyVolts;
			// Above ~13.2 V the alternator is running, so the battery reads full and
			// charging; at rest, lead-acid runs 11.8 V (flat) to 12.8 V (full).
			const charging = v >= 13.2;
			return {
				kind: 'lead',
				fill: charging ? 100 : clamp((v - 11.8) / 1.0, 0, 1) * 100,
				label: `${v.toFixed(1)} V`,
				state: charging || v >= 12.4 ? 'ok' : v >= 12.0 ? 'warn' : 'low',
				charging
			};
		}
		if (info.battery !== null) {
			const level = clamp(info.battery, 0, 100);
			// Traccar's bands: >70 full, >30 half, below that critical.
			return {
				kind: 'cell',
				fill: level,
				label: `${Math.round(level)}%`,
				state: level > 70 ? 'ok' : level > 30 ? 'warn' : 'low',
				charging: info.charging === true
			};
		}
		return null;
	}
</script>

{#if showRange}<TrackRange bind:t_start bind:t_end />{/if}
<div
	class="device-panel w-full h-full flex flex-col bg-[color:var(--km-surface)] shadow-sm"
	class:step={open !== undefined}
>
	{#if open !== undefined}
		<div class="line" class:single>
			<FoldLine
				icon="devices"
				{open}
				title={open ? 'Fold the device list' : single ? 'Change the device' : 'Change the devices'}
				onclick={() => (open = !open)}
				onkeydown={single ? stepKey : undefined}
			>
				{#if chosen.length === 1}<span class="color-dot" style:background={deviceCss(chosen[0])}
					></span>{/if}{foldText}
			</FoldLine>
			{#if single}
				<button
					type="button"
					class="star"
					class:on={!!picked && mainKey === picked}
					disabled={!picked}
					aria-label="Main device"
					aria-pressed={!!picked && mainKey === picked}
					title={picked && mainKey === picked
						? 'Main device: Insights opens on it. Click to unset.'
						: 'Make this your main device: Insights opens on it'}
					on:click={toggleMain}
				>
					<span class="material-icons">{picked && mainKey === picked ? 'star' : 'star_border'}</span
					>
				</button>
			{/if}
		</div>
	{/if}
	<div class="relative" hidden={open === false}>
		<div
			class="absolute left-0 right-0 top-0 h-px bg-gradient-to-r from-transparent via-[color:var(--km-divider)] to-transparent"
		></div>
		<DemoData kind="line" />
		<DeviceSearchRow
			bind:query
			checked={allShown}
			indeterminate={someShown && !allShown}
			disabled={tickable.length === 0}
			ontoggle={single ? null : toggleShown}
		/>
	</div>
	<div
		bind:this={listEl}
		class="device-list-container km-scroll flex-1 overflow-y-auto pb-14"
		hidden={open === false}
	>
		{#if disabledCount > 0}
			<label class="hide-disabled">
				<span>Hide disabled devices ({disabledCount})</span>
				<input type="checkbox" bind:checked={hide} on:change={saveHide} />
			</label>
		{/if}
		{#if q && shown.length === 0}
			<p class="no-match">No device matches “{query.trim()}”.</p>
		{/if}
		{#each groups as group (group.serverId)}
			<div class="server-header">{group.label}</div>
			{#each group.devices as device, i (device.uniqueId ?? `${group.serverId}:${i}`)}
				{@const deviceId = getDeviceId(device)}
				{@const selected = chosenKeys.has(deviceRefKey(getDeviceRef(device)))}
				{@const info = infoFor(device, $deviceInfo)}
				{@const secondary = secondaryText(info, device)}
				{@const power = powerReadout(info)}
				<button
					type="button"
					data-key={deviceRefKey(getDeviceRef(device))}
					class="device-item group w-full text-left p-0 border-0 bg-transparent cursor-pointer"
					class:selected
					class:followed={onpick ? selected : isFollowed(device, currentFollowedDeviceId)}
					class:coverage-off={device.disabled}
					title={device.disabled
						? 'Not loaded — set this device’s coverage under Settings → Stored data'
						: onpick && !single
							? 'Show only this device’s drives'
							: undefined}
					on:click={() => rowClick(device)}
					on:keydown={(e) => (e.key === 'Enter' || e.key === ' ' ? rowClick(device) : null)}
				>
					<div class="px-3 py-2 flex items-start gap-3">
						{#if !single}
							<input
								type="checkbox"
								class="form-checkbox h-5 w-5 mt-0.5 shrink-0 rounded border-[color:var(--km-text-2)]"
								checked={selected}
								on:change={() => selectedDevices.toggle(getDeviceRef(device))}
								on:click|stopPropagation
								title={onpick ? 'Add to or remove from the selection' : undefined}
								disabled={device.disabled}
							/>
						{/if}
						<div class="min-w-0 flex-1">
							<div
								class="device-name text-sm font-medium text-[color:var(--km-text-strong)] truncate"
							>
								<span class="color-dot" style:background={deviceCss(getDeviceRef(device))}></span>
								{device.name ?? `Device ${deviceId}`}
							</div>
							<!-- Identifier left, status right. Letting the status follow the identifier
							     inline put it at a different x on every row, because identifier length
							     varies per device (9 chars to 18). ml-auto pins it to one column beside
							     the power readout instead, and the variance is absorbed by the gap
							     between them; truncate keeps a long identifier from crowding it out. -->
							<div class="device-meta mt-0.5 flex items-baseline gap-2 text-xs">
								{#if secondary}
									<span class="truncate">{secondary}</span>
								{:else if !info}
									<span class="truncate">{device.uniqueId ?? `ID: ${deviceId}`}</span>
								{/if}
								{#if info}
									<span class="status {statusColor(info.status)} ml-auto shrink-0"
										>{statusText(info, nowMs)}</span
									>
								{/if}
							</div>
						</div>
						{#if power}
							<div
								class="power {power.state}"
								class:lead={power.kind === 'lead'}
								title={power.charging ? `${power.label} · charging` : power.label}
							>
								{#if power.kind === 'cell'}
									<svg class="glyph cell" viewBox="0 0 14 24" aria-hidden="true">
										<rect x="4.5" y="0.5" width="5" height="2.5" rx="1" />
										<rect
											x="1.4"
											y="3.4"
											width="11.2"
											height="19.2"
											rx="2.4"
											fill="none"
											stroke="currentColor"
											stroke-width="1.4"
										/>
										<rect
											x="3.2"
											y={4.8 + 16.4 * (1 - power.fill / 100)}
											width="7.6"
											height={(16.4 * power.fill) / 100}
											rx="1"
										/>
										{#if power.charging}
											<path class="bolt" d="M7.9 6.6 4.4 13.6h2.5l-0.8 5.2 3.6-7.2H7.2z" />
										{/if}
									</svg>
								{:else}
									<!-- Vehicle lead battery: wide case, two terminals -->
									<svg class="glyph lead" viewBox="0 0 26 20" aria-hidden="true">
										<rect x="4" y="0.5" width="4.5" height="3" rx="1" />
										<rect x="17.5" y="0.5" width="4.5" height="3" rx="1" />
										<rect
											x="1.4"
											y="3.6"
											width="23.2"
											height="15.8"
											rx="2.2"
											fill="none"
											stroke="currentColor"
											stroke-width="1.4"
										/>
										<rect x="3.4" y="5.6" width={(19.2 * power.fill) / 100} height="11.8" rx="1" />
										{#if power.charging}
											<path class="bolt" d="M14.6 5.9 9.6 12.4h3.1l-1 5.4 5.2-7.6h-3.2z" />
										{/if}
									</svg>
								{/if}
								{#if prefs.deviceBatteryText}
									<span class="lvl">{power.label}</span>
								{/if}
							</div>
						{:else}
							<!-- No reading to show, but the column still holds its width: without it the
							     status on this row stretches into the empty space and leaves the column. -->
							<div class="power" aria-hidden="true"></div>
						{/if}
					</div>
				</button>
				<div class="divider h-px bg-[color:var(--km-surface-strong)]"></div>
			{/each}
		{:else}
			{#if devices.length === 0 && Object.keys($page.data.serverNames ?? {}).length === 0}
				<!-- First run: nothing can appear here before a Traccar is connected or a phone pushes. -->
				<div class="first-run">
					<p>No devices yet.</p>
					{#if $page.data.user?.isAdmin}
						<div class="actions">
							<a href="/settings/connections?guide=1">Connect Traccar</a>
							<a href="/settings/devices?add=1">Add a phone</a>
						</div>
						<DemoData kind="offer" />
					{:else}
						<p class="who">An administrator has to connect Traccar or add a phone.</p>
					{/if}
				</div>
			{:else}
				<div class="p-4 text-center text-[color:var(--km-text-faint-2)] italic">
					No devices available.
				</div>
			{/if}
		{/each}
	</div>
</div>

<style>
	.first-run {
		padding: 1.25rem 1rem;
		text-align: center;
		color: var(--km-text-2);
	}
	.first-run p {
		margin: 0 0 0.75rem;
	}
	.first-run .who {
		color: var(--km-text-muted);
		font-size: 0.875rem;
	}
	.first-run .actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 0.5rem;
	}
	.first-run a {
		display: inline-block;
		padding: 0.45rem 0.9rem;
		border-radius: 6px;
		background: var(--km-accent);
		color: var(--km-on-accent);
		text-decoration: none;
		font-size: 0.875rem;
	}
	/* A step of the page's column: its rows set its height, the column scrolls
	   and clears the bottom menu, the column paints the surface. */
	.device-panel.step {
		flex: 0 0 auto;
		height: auto;
		background: transparent;
		box-shadow: none;
	}
	.device-panel.step .device-list-container {
		flex: 0 0 auto;
		overflow: visible;
		padding-bottom: 0;
	}
	/* The fold line and, on a page of one device, its star beside it. */
	.line.single {
		display: flex;
		align-items: stretch;
	}
	.line.single > :global(.fold-line) {
		flex: 1;
		min-width: 0;
	}
	.star {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 44px;
		background: none;
		border: none;
		border-top: 1px solid var(--km-border-field);
		color: var(--km-text-faint-2);
		cursor: pointer;
	}
	.star:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.star.on,
	.star:hover:not(:disabled) {
		color: var(--km-yellow);
	}
	.no-match {
		padding: 10px 12px;
		font-size: 12px;
		color: var(--km-text-faint);
	}
	.color-dot {
		display: inline-block;
		width: 10px;
		height: 10px;
		margin-right: 6px;
		border-radius: 50%;
		vertical-align: 0;
	}
	/* Base button styles */
	.device-item {
		position: relative;
		display: block;
		width: 100%;
		text-align: left;
		cursor: pointer;
		padding: 0;
		margin: 0;
		border: none;
		background: none;
	}

	/* Base transition for all states */
	.device-item > div:first-child {
		transition: background-color 0.2s ease;
	}

	/* Unselected state */
	.device-item:not(.selected):not(.followed) > div:first-child {
		background-color: transparent;
	}

	.device-item:not(.selected):not(.followed):hover > div:first-child {
		background-color: var(--km-tint-10);
	}

	/* Selected items */
	.device-item.selected {
		background-color: var(--km-surface-sunk);
	}

	.device-item.selected:hover:not(:disabled) {
		background-color: var(--km-surface-raised) !important;
	}

	/* Followed items */
	.device-item.followed {
		background-color: var(--km-surface-raised);
	}

	.device-item.followed:hover:not(:disabled) {
		background-color: var(--km-surface-strong) !important;
	}

	/* km_devices.disabled = the loader is not covering this device, so there is nothing of
	   it to put on the map and its checkbox is inert. Greyed because an unexplained dead
	   control reads as a broken one -- the row now says "not loaded" before you click it,
	   and the title says where to change that. Dimming the CONTENT rather than the button
	   keeps the hover background at full strength, so the row still responds to the
	   pointer: it is unavailable, not absent. */
	.device-item.coverage-off > div:first-child {
		opacity: 0.4;
	}

	.device-item.coverage-off:hover > div:first-child {
		opacity: 0.55;
	}

	.server-header {
		padding: 6px 12px;
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.4px;
		text-transform: uppercase;
		color: var(--km-text-cool-dim);
		background-color: var(--km-surface-deep);
		border-bottom: 1px solid var(--km-line-faint);
	}

	.hide-disabled {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 8px;
		padding: 6px 12px;
		font-size: 12px;
		color: var(--km-text-cool-dim);
		background-color: var(--km-surface-deep);
		border-bottom: 1px solid var(--km-line-faint);
		cursor: pointer;
		user-select: none;
	}

	.hide-disabled input {
		accent-color: var(--km-accent);
	}

	/* Scrollbar: the shared .km-scroll class in app.css (on the element). */

	/* Base text colours */
	.device-name {
		color: var(--km-text-strong); /* near white */
	}

	.device-meta {
		color: var(--km-text-cool); /* light grey */
	}

	/* Status reading; nowrap keeps a two-word reading on one line. */
	.status {
		font-weight: 500;
		white-space: nowrap;
	}

	/* Traccar's own status palette (getStatusColor): success / error / neutral. */
	.status.online {
		color: var(--km-ok-up); /* green-400 */
	}
	.status.offline {
		color: var(--km-danger); /* red-400 */
	}
	.status.unknown {
		color: var(--km-text-cool-dim); /* neutral-400 — status unknown, or no timestamp to judge */
	}

	/* Power column: glyph over the reading, centred on the two text lines. ONE width
	   for both device kinds -- a per-kind width staggered the column by 10px in a
	   mixed fleet, so a phone's "33%" and a tracker's "12.6 V" sat on different
	   vertical lines. Sized for the widest label (the voltage). */
	.power {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 3px;
		flex-shrink: 0;
		width: 40px;
		align-self: center;
		line-height: 1;
	}

	.power .glyph {
		fill: currentColor;
	}

	.power .glyph.cell {
		width: 12px;
		height: 20px;
	}

	.power .glyph.lead {
		width: 22px;
		height: 17px;
	}

	.power .lvl {
		font-size: 10px;
		font-variant-numeric: tabular-nums;
		letter-spacing: 0.2px;
		opacity: 0.85;
	}

	.power.ok {
		color: var(--km-ok-up);
	}
	.power.warn {
		color: var(--km-amber);
	}
	.power.low {
		color: var(--km-danger);
	}

	/* The charging bolt sits ON the fill, so it needs the row background's contrast. */
	.power .bolt {
		fill: var(--km-surface-sunk);
		stroke: var(--km-surface-sunk);
		stroke-width: 0.6;
	}

	/* Adjust colours when a name is followed (darker background) */
	.device-item.followed .device-name {
		color: var(--km-text-strong);
	}

	.device-item.followed .device-meta {
		color: var(--km-series-light);
	}

	/* Text color overrides for selected dark background */
	.device-item.selected .device-name {
		color: var(--km-text-strong); /* neutral-100 */
	}

	.device-item.selected .device-meta {
		color: var(--km-text-cool); /* neutral-300 */
	}
</style>
