<!--
  The device panel of /map, Route analysis and Replay: the track range above
  the device list, over the shared selectedDevices. The search row's tick takes
  the rows shown; a row click follows its device, or picks it (onpick), where
  the selected rows wear the followed highlight. With `open` set the list is a
  step of the page's column: one line names the selection and folds the list,
  which then sizes to its rows instead of scrolling itself.
-->
<script lang="ts" module>
	import { setDeviceOrder } from '$lib/utils/deviceColor';
	import type { UserPrefs } from '$lib/userPrefs';

	/**
	 * The devices a page lists, from the user's whole list: the hideDisabledDevices
	 * pref drops coverage-off ones unless the session peek (showDisabledDevices) is
	 * on. disabledCount is what the pref could hide, not what is hidden, so the
	 * panel's "Show all devices" survives its own toggle. Track colours follow the
	 * whole list, so a device keeps its colour on every page.
	 */
	export function listDevices<T extends { serverId: string; id: number; disabled: boolean }>(
		all: T[],
		prefs: UserPrefs,
		peek: boolean
	): { devices: T[]; disabledCount: number } {
		setDeviceOrder(all.map((d) => ({ serverId: d.serverId, deviceId: d.id })));
		const hide = prefs.hideDisabledDevices;
		return {
			devices: all.filter((d) => !hide || peek || !d.disabled),
			disabledCount: hide ? all.filter((d) => d.disabled).length : 0
		};
	}
</script>

<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import { searchDevices } from '$lib/utils/deviceSearch';
	import TrackRange from '$lib/components/stats/TrackRange.svelte';
	import FoldLine from '$lib/components/stats/FoldLine.svelte';
	import { deviceCss } from '$lib/utils/deviceColor';
	import { followDevice } from '$lib/stores/shared';
	import { selectedDevices, selectedDeviceKeys } from '$lib/stores/devices';
	import { showDisabledDevices } from '$lib/stores/ui';
	import { deviceInfo, loadDeviceDetails } from '$lib/stores/deviceInfo';
	import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import type { DeviceDetail } from '$lib/types';

	/** The track range, the page's. */
	export let t_start: Date;
	export let t_end: Date;
	/** The page's list (listDevices): FrontendDevice, serverId + id. */
	export let devices: {
		serverId: string;
		deviceId?: number;
		id?: number;
		name?: string;
		uniqueId?: string;
		disabled?: boolean;
	}[] = [];
	// serverId -> display name, for the per-server group headers.
	export let serverNames: Record<string, string> = {};
	/** The viewer's own UI preferences; the rows read the device-row keys off it. */
	export let prefs: UserPrefs = USER_PREFS_DEFAULTS;
	/** How many devices the hideDisabledDevices pref can hide; >0 renders the override. */
	export let disabledCount = 0;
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
	let query = '';

	/** The selection in one line: the device's name, or how many. */
	$: foldText =
		$selectedDevices.length === 0
			? 'No device selected'
			: $selectedDevices.length === 1
				? nameOf($selectedDevices[0])
				: `${$selectedDevices.length} devices`;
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
	$: groups = [...groupByServer(shown).entries()]
		.map(([serverId, devs]) => ({
			serverId,
			label: serverNames[serverId] || serverId,
			devices: devs
		}))
		.sort((a, b) => a.label.localeCompare(b.label));
	function groupByServer(list: Dev[]): Map<string, Dev[]> {
		const m = new Map<string, Dev[]>();
		for (const d of list) m.set(d.serverId, [...(m.get(d.serverId) ?? []), d]);
		return m;
	}

	function toggleFollow(deviceId: number) {
		followDevice.set($followDevice === deviceId ? null : deviceId);
	}
	const rowClick = (d: Dev) => (onpick ? onpick(getDeviceRef(d)) : toggleFollow(getDeviceId(d)));

	$: currentFollowedDeviceId = $followDevice;

	// --- Row detail (status / battery / the configurable field) -----------------
	// Live detail comes from ONE upstream (the relay's server), so it is applied
	// only to that server's devices — ids collide across servers.
	// The store value is passed IN, not read from the closure: the template must
	// reference $deviceInfo itself, or the rows never re-render when it updates.
	type DeviceInfoState = { serverId: string | null; byDevice: Record<number, DeviceDetail> };
	function infoFor(dev: Dev, state: DeviceInfoState): DeviceDetail | null {
		if (state.serverId !== dev.serverId) return null;
		return state.byDevice[getDeviceId(dev)] ?? null;
	}

	/** The followed row: the follow is the live server's bare id, so only that server's row wears it. */
	function isFollowed(dev: Dev, followed: number | null, state: DeviceInfoState): boolean {
		if (followed !== getDeviceId(dev)) return false;
		return state.serverId === null || state.serverId === dev.serverId;
	}

	const SECOND_MS = 1_000;
	const MINUTE_MS = 60 * SECOND_MS;

	/**
	 * Relative age, Traccar's shape: "2 minutes ago", "3 days ago". Built on
	 * Intl.RelativeTimeFormat with the locale PINNED -- the browser default renders a
	 * different string per machine, and this column has to read the same for everyone
	 * looking at the same fleet.
	 *
	 * Unit is chosen here rather than by Intl: it has no notion of "pick the sensible
	 * one", so the ladder below is the same succession dayjs's fromNow walks (seconds
	 * to minutes at a minute, to hours at an hour, to days at a day, then months and
	 * years). Coarse on purpose -- past a few minutes nobody reads the seconds, and a
	 * value that changes every second is a value the eye cannot rest on.
	 */
	const RELATIVE = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' });
	const LADDER: [Intl.RelativeTimeFormatUnit, number][] = [
		['second', 60],
		['minute', 60],
		['hour', 24],
		['day', 30],
		['month', 12],
		['year', Infinity]
	];

	function fromNow(iso: string, now: number): string {
		// Clamp: a device whose clock runs ahead would otherwise report a future time.
		let value = Math.max(0, Math.round((now - new Date(iso).getTime()) / SECOND_MS));
		for (const [unit, span] of LADDER) {
			if (value < span || span === Infinity) return RELATIVE.format(-value, unit);
			value = Math.round(value / span);
		}
		return RELATIVE.format(-value, 'year');
	}

	/**
	 * Status column, following Traccar's own rule (traccar-web DeviceRow.jsx): an
	 * ONLINE device shows the WORD, not a time, and only a device that is not online
	 * shows how long ago it was last heard from. A device with no timestamp at all
	 * falls back to the word too, since there is nothing to count from.
	 *
	 * The reason the word beats a number for a live device: a running counter on a
	 * healthy row invites the reader to interpret its magnitude, and the magnitude of
	 * "time since last packet" is meaningless while packets are arriving -- a
	 * five-hour counter reads as five hours of DRIVING. "Online"
	 * cannot be misread. The number is kept for exactly the case where its magnitude is
	 * the point: the device has stopped, and how long ago it stopped is the question.
	 */
	function statusText(info: DeviceDetail, now: number): string {
		if (info.status === 'online' || !info.lastUpdate) {
			return info.status.charAt(0).toUpperCase() + info.status.slice(1);
		}
		return fromNow(info.lastUpdate, now);
	}

	/**
	 * Colour from Traccar's status, matching its own palette (getStatusColor): online
	 * green, offline red, anything else neutral. This replaces colouring by AGE -- the
	 * two disagreed, and a row that showed a green age while Traccar called the
	 * device online was making a claim about freshness the flag was not making. One
	 * source now answers both what the column says and what colour it says it in.
	 */
	function statusColor(status: string): 'online' | 'offline' | 'unknown' {
		return status === 'online' ? 'online' : status === 'offline' ? 'offline' : 'unknown';
	}

	/**
	 * Relative readings change at minute granularity at the finest, so a wake a minute
	 * refreshes every one of them. The old adaptive schedule existed to drive a seconds
	 * counter; with no seconds on screen there is nothing left for it to adapt to.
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
		return info?.[field] ?? '';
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
	class="device-panel w-full h-full flex flex-col bg-neutral-800 shadow-sm"
	class:step={open !== undefined}
>
	{#if open !== undefined}
		<FoldLine
			icon="devices"
			{open}
			title={open ? 'Fold the device list' : 'Change the devices'}
			onclick={() => (open = !open)}
		>
			{#if $selectedDevices.length === 1}<span
					class="color-dot"
					style:background={deviceCss($selectedDevices[0])}
				></span>{/if}{foldText}
		</FoldLine>
	{/if}
	<div class="relative" hidden={open === false}>
		<div
			class="absolute left-0 right-0 top-0 h-px bg-gradient-to-r from-transparent via-[#374151] to-transparent"
		></div>
		<div class="device-controls search-row bg-[#1e1e1e] border-b border-[#2a2a2a]">
			<input
				type="checkbox"
				class="form-checkbox h-5 w-5 shrink-0 rounded"
				checked={allShown}
				indeterminate={someShown && !allShown}
				disabled={tickable.length === 0}
				title={allShown ? 'Untick the devices shown' : 'Tick the devices shown'}
				aria-label="Tick or untick all devices shown"
				on:change={toggleShown}
			/>
			<input
				type="search"
				placeholder="Search devices"
				bind:value={query}
				aria-label="Search devices"
			/>
			<span class="material-icons">search</span>
		</div>
	</div>
	<div class="device-list-container km-scroll flex-1 overflow-y-auto pb-14" hidden={open === false}>
		{#if disabledCount > 0}
			<!-- Session-only peek past the hideDisabledDevices pref; the pref itself
			     lives in /settings/preferences and stays untouched. -->
			<label class="show-disabled">
				<span>Show all devices ({disabledCount} disabled)</span>
				<input type="checkbox" bind:checked={$showDisabledDevices} />
			</label>
		{/if}
		{#if q && shown.length === 0}
			<p class="no-match">No device matches “{query.trim()}”.</p>
		{/if}
		{#each groups as group (group.serverId)}
			<div class="server-header">{group.label}</div>
			{#each group.devices as device, i (device.uniqueId ?? `${group.serverId}:${i}`)}
				{@const deviceId = getDeviceId(device)}
				{@const selected = $selectedDeviceKeys.has(deviceRefKey(getDeviceRef(device)))}
				{@const info = infoFor(device, $deviceInfo)}
				{@const secondary = secondaryText(info, device)}
				{@const power = powerReadout(info)}
				<button
					type="button"
					class="device-item group w-full text-left p-0 border-0 bg-transparent cursor-pointer"
					class:selected
					class:followed={onpick
						? selected
						: isFollowed(device, currentFollowedDeviceId, $deviceInfo)}
					class:coverage-off={device.disabled}
					title={device.disabled
						? 'Not loaded — set this device’s coverage under Settings → Devices'
						: onpick
							? 'Show only this device’s drives'
							: undefined}
					on:click={() => rowClick(device)}
					on:keydown={(e) => (e.key === 'Enter' || e.key === ' ' ? rowClick(device) : null)}
				>
					<div class="px-3 py-2 flex items-start gap-3">
						<input
							type="checkbox"
							class="form-checkbox h-5 w-5 mt-0.5 shrink-0 text-primary-600 rounded border-neutral-300 focus:ring-primary-500"
							checked={selected}
							on:change={() => selectedDevices.toggle(getDeviceRef(device))}
							on:click|stopPropagation
							title={onpick ? 'Add to or remove from the selection' : undefined}
							disabled={device.disabled}
						/>
						<div class="min-w-0 flex-1">
							<div class="device-name text-sm font-medium text-white truncate">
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
				<div class="divider h-px bg-neutral-700"></div>
			{/each}
		{:else}
			{#if devices.length === 0 && Object.keys($page.data.serverNames ?? {}).length === 0}
				<!-- First run: nothing can appear here before a Traccar is connected. -->
				<div class="first-run">
					<p>No Traccar connected.</p>
					{#if $page.data.user?.isAdmin}
						<a href="/settings/connections?guide=1">Connect Traccar</a>
					{:else}
						<p class="who">An administrator has to connect Traccar.</p>
					{/if}
				</div>
			{:else}
				<div class="p-4 text-center text-neutral-500 italic">No devices available.</div>
			{/if}
		{/each}
	</div>
</div>

<style>
	.first-run {
		padding: 1.25rem 1rem;
		text-align: center;
		color: #d4d4d4;
	}
	.first-run p {
		margin: 0 0 0.75rem;
	}
	.first-run .who {
		color: #a3a3a3;
		font-size: 0.875rem;
	}
	.first-run a {
		display: inline-block;
		padding: 0.45rem 0.9rem;
		border-radius: 6px;
		background: rgba(70, 120, 220, 0.9);
		color: #fff;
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
	.no-match {
		padding: 10px 12px;
		font-size: 12px;
		color: #888;
	}
	.search-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 12px;
		height: 37px;
	}
	.search-row > .material-icons {
		font-size: 18px;
		color: #888;
	}
	.search-row input[type='search'] {
		flex: 1 1 auto;
		min-width: 0;
		padding: 4px 6px;
		background: transparent;
		border: none;
		color: #fff;
		font-size: 13px;
		outline: none;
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
		background-color: rgba(255, 255, 255, 0.1);
	}

	/* Selected items */
	.device-item.selected {
		background-color: #1e1e1e;
	}

	.device-item.selected:hover:not(:disabled) {
		background-color: #3a3a3a !important;
	}

	/* Followed items */
	.device-item.followed {
		background-color: #3a3a3a;
	}

	.device-item.followed:hover:not(:disabled) {
		background-color: #4a4a4a !important;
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
		color: #9ca3af;
		background-color: #161616;
		border-bottom: 1px solid #2a2a2a;
	}

	.show-disabled {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 8px;
		padding: 6px 12px;
		font-size: 12px;
		color: #9ca3af;
		background-color: #161616;
		border-bottom: 1px solid #2a2a2a;
		cursor: pointer;
		user-select: none;
	}

	.show-disabled input {
		accent-color: #2563eb;
	}

	/* Scrollbar: the shared .km-scroll class in app.css (on the element). */

	/* Base text colours */
	.device-name {
		color: #f5f5f5; /* near white */
	}

	.device-meta {
		color: #d1d5db; /* light grey */
	}

	/* Status reading. Proportional now, not monospaced: the old fixed-width font was
	   there to stop an hh:mm:ss counter jittering as its digits changed, and "3 days
	   ago" has no digit that ticks. nowrap keeps a two-word reading on one line. */
	.status {
		font-weight: 500;
		white-space: nowrap;
	}

	/* Traccar's own status palette (getStatusColor): success / error / neutral. */
	.status.online {
		color: #4ade80; /* green-400 */
	}
	.status.offline {
		color: #f87171; /* red-400 */
	}
	.status.unknown {
		color: #9ca3af; /* neutral-400 — status unknown, or no timestamp to judge */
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
		color: #4ade80;
	}
	.power.warn {
		color: #fbbf24;
	}
	.power.low {
		color: #f87171;
	}

	/* The charging bolt sits ON the fill, so it needs the row background's contrast. */
	.power .bolt {
		fill: #1e1e1e;
		stroke: #1e1e1e;
		stroke-width: 0.6;
	}

	/* Adjust colours when a name is followed (darker background) */
	.device-item.followed .device-name {
		color: #ffffff;
	}

	.device-item.followed .device-meta {
		color: #e5e7eb;
	}

	/* Text color overrides for selected dark background */
	.device-item.selected .device-name {
		color: #f9fafb; /* neutral-100 */
	}

	.device-item.selected .device-meta {
		color: #d1d5db; /* neutral-300 */
	}

	.device-controls {
		position: relative;
		background-color: #1e1e1e;
		border-bottom: 1px solid #2a2a2a;
	}
</style>
