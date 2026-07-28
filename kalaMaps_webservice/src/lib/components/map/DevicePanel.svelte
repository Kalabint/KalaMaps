<script lang="ts">
	import { createEventDispatcher, onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import { followDevice } from '$lib/stores/shared';
	import { selectedDevices, selectedDeviceKeys } from '$lib/stores/devices';
	import { deviceInfo } from '$lib/stores/deviceInfo';
	import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';
	import { USER_PREFS_DEFAULTS, type UserPrefs } from '$lib/userPrefs';
	import type { DeviceDetail } from '$lib/types';

	// Props (FrontendDevice: carries serverId + id)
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

	const getDeviceId = (d: { deviceId?: number; id?: number }): number =>
		(d.deviceId ?? d.id) as number;
	const getDeviceRef = (d: { serverId: string; deviceId?: number; id?: number }): DeviceRef => ({
		serverId: d.serverId,
		deviceId: getDeviceId(d)
	});

	type Dev = (typeof devices)[number];
	// Devices grouped under their server, each group sorted under its display label.
	$: groups = [...groupByServer(devices).entries()]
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

	// Select-all / clear span the whole device list, so they stay dispatched to the
	// parent (which holds the unfiltered list); per-device toggles hit the store directly.
	const dispatch = createEventDispatcher<{
		close: void;
		setAll: void;
		setNone: void;
	}>();

	function selectAllDevices() {
		dispatch('setAll');
	}

	function deselectAllDevices() {
		dispatch('setNone');
	}

	function toggleFollow(deviceId: number) {
		followDevice.set($followDevice === deviceId ? null : deviceId);
	}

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

	const SECOND_MS = 1_000;
	const MINUTE_MS = 60 * SECOND_MS;
	const HOUR_MS = 60 * MINUTE_MS;
	/** Past this the counter drops its seconds — and with them the need for a 1 s tick. */
	const SECONDS_UNTIL_MS = 12 * HOUR_MS;
	const STALE_AFTER_MS = 24 * HOUR_MS;

	const pad = (n: number) => String(n).padStart(2, '0');

	/**
	 * How long since the device was last heard from, at three resolutions:
	 *
	 *   < 12h   03h07m09s          live counter, ticking every second
	 *   < 24h   13h45m             still counting; the second stopped being information
	 *   >= 24h  2026-01-15 12:00   at a day out "how long ago" is no longer a number
	 *                              anyone holds in their head, so name the moment
	 *
	 * UNIT LETTERS, NOT COLONS, on the two counters. Colons made an elapsed time read
	 * as a wall clock -- "03:07:09" is indistinguishable from 3am at a glance, and it
	 * shared a column with absolute stamps whose time half is punctuated the same way.
	 * Two colon-separated numbers side by side, one naming a moment and one counting
	 * away from it in the opposite direction. The letters make the direction explicit,
	 * and cost nothing: both counters stay fixed-width, so the column cannot wobble.
	 *
	 * Both boundaries earn their keep twice. SECONDS_UNTIL_MS decides the format AND
	 * the refresh rate -- a reading with no seconds in it cannot change more than once
	 * a minute, so it must not cost a wake a second. STALE_AFTER_MS is the same 24h
	 * line that turns the colour orange, so format and colour can never disagree about
	 * what stale means: a counter is always green, an absolute stamp always orange.
	 *
	 * Absolute side is ISO 8601 in LOCAL time, built by hand rather than through Intl
	 * (every locale renders its own thing; the browser default gave US dates like
	 * 7/4/26, 7:15 AM). No seconds there either, for the same reason.
	 */
	function lastSeen(iso: string, now: number): string {
		const d = new Date(iso);
		// Clamp: a device whose clock runs ahead would otherwise report a negative age.
		const age = Math.max(0, now - d.getTime());
		if (age < SECONDS_UNTIL_MS) {
			const s = Math.floor(age / SECOND_MS);
			return `${pad(Math.floor(s / 3600))}h${pad(Math.floor(s / 60) % 60)}m${pad(s % 60)}s`;
		}
		if (age < STALE_AFTER_MS) {
			const m = Math.floor(age / MINUTE_MS);
			// 12..23, so the hour is two digits without padding. Padded out to the width of
			// the seconds form so h and m stay in the same place whether ss is there or not
			// -- the column is monospaced precisely so this padding lands (see .status).
			return `${Math.floor(m / 60)}h${pad(m % 60)}m`.padEnd(9);
		}
		const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
		return `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
	}

	/**
	 * The age counts up on its own. Its base is the device's OWN last known timestamp,
	 * so a WS push carrying a newer lastUpdate resets that row's counter to zero for
	 * free -- the push moves the base, it does not move this clock.
	 *
	 * CAPPED at the resolution actually on screen, set by the FRESHEST row since that
	 * is the one whose reading turns over soonest. Only an hh:mm:ss counter needs a
	 * wake every second; once the freshest device is over SECONDS_UNTIL_MS old, no row
	 * displays a second and a wake a minute is enough -- sixty times less work for a
	 * list of long-silent devices. Re-arming is driven off freshestMs, so a push that
	 * brings a device back restores the fast rate immediately rather than at the end
	 * of a slow timeout.
	 *
	 * Every consumer takes `now` as an argument instead of calling Date.now() itself:
	 * that is what makes Svelte treat it as a dependency, and it keeps the text and
	 * the colour reading the same instant.
	 */
	let nowMs = Date.now();
	let tickId: ReturnType<typeof setTimeout> | undefined;

	$: freshestMs = Object.values($deviceInfo.byDevice).reduce(
		(max, d) => (d.lastUpdate ? Math.max(max, new Date(d.lastUpdate).getTime()) : max),
		0
	);

	function scheduleTick(freshest: number) {
		clearTimeout(tickId);
		const showingSeconds = Date.now() - freshest < SECONDS_UNTIL_MS;
		tickId = setTimeout(
			() => {
				nowMs = Date.now();
				scheduleTick(freshestMs);
			},
			showingSeconds ? SECOND_MS : MINUTE_MS
		);
	}

	$: if (browser) scheduleTick(freshestMs);
	onDestroy(() => clearTimeout(tickId));

	/**
	 * The timestamp IS the status: when a device was last heard from says more than
	 * the word "Online" did, so every row shows its last fix and only falls back to
	 * the word when there is no timestamp to show at all.
	 */
	function statusText(info: DeviceDetail, now: number): string {
		if (!info.lastUpdate) return info.status.charAt(0).toUpperCase() + info.status.slice(1);
		return lastSeen(info.lastUpdate, now);
	}

	/**
	 * Colour by AGE OF THE FIX, deliberately not by Traccar's online flag: a device
	 * Traccar still calls online but has not reported since yesterday is exactly the
	 * case the green should stop vouching for.
	 */
	function statusAge(info: DeviceDetail, now: number): 'fresh' | 'stale' | 'none' {
		if (!info.lastUpdate) return 'none';
		return now - new Date(info.lastUpdate).getTime() >= STALE_AFTER_MS ? 'stale' : 'fresh';
	}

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

<div class="device-panel w-full h-full flex flex-col bg-neutral-800 shadow-sm">
	<div class="relative">
		<div
			class="absolute left-0 right-0 top-0 h-px bg-gradient-to-r from-transparent via-[#374151] to-transparent"
		></div>
		<div class="device-controls grid grid-cols-2 relative bg-[#1e1e1e] border-b border-[#2a2a2a]">
			<button
				class="w-full py-2 px-4 text-sm font-medium text-white bg-transparent hover:bg-[#3a3a3a] disabled:opacity-50 disabled:cursor-not-allowed relative"
				on:click={selectAllDevices}
				disabled={devices.length === 0}
			>
				Select All
			</button>
			<div class="absolute left-1/2 top-0 bottom-0 w-px bg-[#374151]"></div>
			<button
				class="w-full py-2 px-4 text-sm font-medium text-white bg-transparent hover:bg-[#3a3a3a] disabled:opacity-50 disabled:cursor-not-allowed"
				on:click={deselectAllDevices}
				disabled={devices.length === 0}
			>
				Clear All
			</button>
		</div>
	</div>
	<div class="device-list-container km-scroll flex-1 overflow-y-auto pb-14">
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
					class:followed={currentFollowedDeviceId === deviceId}
					on:click={() => toggleFollow(deviceId)}
					on:keydown={(e) => (e.key === 'Enter' || e.key === ' ' ? toggleFollow(deviceId) : null)}
				>
					<div class="px-3 py-2 flex items-start gap-3">
						<input
							type="checkbox"
							class="form-checkbox h-5 w-5 mt-0.5 shrink-0 text-primary-600 rounded border-neutral-300 focus:ring-primary-500"
							checked={selected}
							on:change={() => selectedDevices.toggle(getDeviceRef(device))}
							on:click|stopPropagation
							disabled={device.disabled}
						/>
						<div class="min-w-0 flex-1">
							<div class="device-name text-sm font-medium text-white truncate">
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
									<span class="status {statusAge(info, nowMs)} ml-auto shrink-0"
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
			<div class="p-4 text-center text-neutral-500 italic">No devices available.</div>
		{/each}
	</div>
</div>

<style>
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

	/* Scrollbar: the shared .km-scroll class in app.css (on the element). */

	/* Base text colours */
	.device-name {
		color: #f5f5f5; /* near white */
	}

	.device-meta {
		color: #d1d5db; /* light grey */
	}

	/* Last-fix reading. Monospaced and pre so the h/m/s letters hold the same column
	   whether or not the seconds are present: past 12h the counter drops "00s" and
	   pads the gap with spaces, which only lines up if every glyph is one cell wide.
	   Proportional digits (even tabular ones) would not do it -- tabular-nums equalises
	   digits but leaves the space narrower than the "35s" it stands in for. */
	.status {
		font-weight: 500;
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		white-space: pre;
	}
	/* Age of the last fix, not the online flag — see statusAge(). */
	.status.fresh {
		color: #4ade80; /* green-400 — heard from within the day */
	}
	.status.stale {
		color: #fbbf24; /* amber-400 — over a day old, online or not */
	}
	.status.none {
		color: #9ca3af; /* neutral-400 — no timestamp to judge */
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

	.device-controls button[disabled] {
		color: #9ca3af; /* neutral-400 */
	}

	/* Button container */
	.device-controls {
		position: relative;
		background-color: #1e1e1e;
		border-bottom: 1px solid #2a2a2a;
	}

	.device-controls > button:first-child {
		border-top-right-radius: 0;
		border-bottom-right-radius: 0;
	}

	.device-controls > button:last-child {
		border-top-left-radius: 0;
		border-bottom-left-radius: 0;
	}
</style>
