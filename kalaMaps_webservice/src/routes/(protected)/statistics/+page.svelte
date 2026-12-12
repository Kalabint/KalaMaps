<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import StatsFrame from '$lib/components/stats/StatsFrame.svelte';
	import '$lib/components/pulse/widgets.css';
	import { WIDGET_DEFS, widgetComponent } from '$lib/components/pulse/registry';
	import {
		addWidget,
		hiddenWidgets,
		layoutToStore,
		moveWidget,
		needsRoutine,
		partsParam,
		removeWidget,
		reorderWidget,
		resolveLayout,
		toggleWidgetWidth,
		unionNeeds
	} from '$lib/components/pulse/layout';
	import type {
		DayCell,
		Detail,
		PulseWidgetCtx,
		PulseShownWidget,
		Routine,
		Trip
	} from '$lib/components/pulse/types';
	import { STATS_TOOLS, rememberStatsTool, statsMenuRequest } from '$lib/components/stats/tools';
	import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
	import { LiveData } from '$lib/stores/shared';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import { openTRCWebSocket } from '$lib/utils/live/traccar_ws';
	import { liveSeries, mergeSeries, type LiveFix } from '$lib/utils/pulseLive';
	import { fmtDistance } from '$lib/utils/route_eta.js';
	import { ago } from '$lib/utils/settingsPage';
	import { urlSlice } from '$lib/utils/urlState';
	import { defaultPulseDevice, fleetFigures } from '$lib/utils/pulseWindow';
	import { fmtKm } from '$lib/utils/pulseCurves';

	let {
		data
	}: {
		data: {
			serverNames?: Record<string, string>;
			user?: { prefs?: { mainDevice?: string | null; pulseWidgets?: string[] | null } };
		};
	} = $props();

	const pulseUrl = urlSlice('trip');
	const linked = pulseUrl.read($page.url).device;
	// State: the URL effect below has to run again once it turns true.
	let deviceChecked = $state(false);

	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics')!;
	let menuOpen = $state(false);
	if (browser) rememberStatsTool(TOOL.href);
	$effect(() => {
		if (browser && $statsMenuRequest > 0) {
			menuOpen = !menuOpen;
			statsMenuRequest.set(0);
		}
	});

	let insetLeft = $state(0);
	let insetBottom = $state(0);

	interface DeviceRow {
		key: string;
		deviceId: number;
		byDay: DayCell[];
		lastFixMs: number | null;
	}

	const tz = browser ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
	const RANGES = [7, 14, 30];

	// A link that names a device opens it; otherwise the fleet, to pick from by activity.
	let tab = $state<'personal' | 'general'>(linked ? 'personal' : 'general');
	let range = $state(7);
	let devices = $state(
		new Map<
			string,
			{ name: string; serverId: string; serverName: string; lastFixMs: number | null }
		>()
	);
	let selected = $state<string | null>(null);
	let mainDevice = $state<string | null>(null);

	let fleetLoading = $state(true);
	let fleetError = $state<string | null>(null);
	let fleetDays = $state<string[]>([]);
	let todayLabel = $state<string | null>(null);
	let fleet = $state<DeviceRow[]>([]);

	let devLoading = $state(false);
	let devError = $state<string | null>(null);
	let devDays = $state<string[]>([]);
	let devRow = $state<DeviceRow | null>(null);
	let detail = $state<Detail | null>(null);
	/** Its own request: the 63-day trip query must not hold up the other cards. */
	let routine = $state<Routine | null>(null);
	let day = $state<string | null>(null);
	let hoverTrip = $state<Trip | null>(null);
	let nowMs = $state(Date.now());

	// Layout: `saved` is the persisted list (null = default), `draft` the one being edited.
	let saved = $state<string[] | null>(untrack(() => data.user?.prefs?.pulseWidgets ?? null));
	let editing = $state(false);
	let draft = $state<string[] | null>(null);
	let saving = $state(false);
	let saveError = $state<string | null>(null);
	const shown = $derived(resolveLayout(editing ? draft : saved, WIDGET_DEFS));
	const hidden = $derived(hiddenWidgets(shown, WIDGET_DEFS));
	const needs = $derived(unionNeeds(shown));
	// A string, so the effects below only re-run when the wanted parts change.
	const wantedParts = $derived(partsParam(needs));
	const wantsRoutine = $derived(needsRoutine(needs));
	/** The `parts` the last detail load asked for, set when it starts: a failed load must not retry by itself. */
	let attemptedParts: string | null = null;

	function lastFixOf(byDay: DayCell[]): number | null {
		const last = byDay.reduce((a, c) => Math.max(a, c.lastFixMs ?? 0), 0);
		return last > 0 ? last : null;
	}

	async function fetchPulse(days: number, device?: string, parts?: string) {
		const qs = new URLSearchParams({ tz, days: String(days) });
		if (device) qs.set('device', device);
		if (device && parts !== undefined) qs.set('parts', parts);
		const res = await fetch(`/api/pulse?${qs}`);
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return res.json();
	}

	async function loadFleet() {
		fleetLoading = true;
		fleetError = null;
		try {
			const body = await fetchPulse(7);
			fleetDays = body.days ?? [];
			todayLabel = body.today ?? null;
			fleet = (body.devices ?? []).map((d: DeviceRow) => ({
				...d,
				lastFixMs: lastFixOf(d.byDay)
			}));
		} catch (e) {
			fleetError = e instanceof Error ? e.message : String(e);
		} finally {
			fleetLoading = false;
		}
	}

	let devReq = 0;
	// Keyed on the device alone: a range change reloads the detail, not this.
	let routineReq = 0;
	let routineKey: string | null = null;
	async function loadRoutine(key: string) {
		if (routineKey === key) return;
		routineKey = key;
		routine = null;
		const req = ++routineReq;
		try {
			const res = await fetch(`/api/pulse/routine?${new URLSearchParams({ tz, device: key })}`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const body = (await res.json()) as Routine;
			if (req === routineReq) routine = body;
		} catch {
			// The five cards stay hidden; a later load may retry.
			if (req === routineReq) routineKey = null;
		}
	}
	async function loadDevice() {
		const key = selected;
		if (!key) return;
		const req = ++devReq;
		devLoading = true;
		liveFixes = [];
		devError = null;
		if (wantsRoutine) void loadRoutine(key);
		const parts = wantedParts;
		attemptedParts = parts;
		try {
			const body = await fetchPulse(range, key, parts);
			if (req !== devReq) return;
			devDays = body.days ?? [];
			todayLabel = body.today ?? todayLabel;
			const row = (body.devices ?? [])[0] as DeviceRow | undefined;
			devRow = row ? { ...row, lastFixMs: lastFixOf(row.byDay) } : null;
			detail = body.detail ?? null;
			liveFixes = (detail?.tail ?? []).map(([t, lon, lat, kmh]) => ({ t, lon, lat, kmh }));
			nowMs = Date.now();
			if (!day || !devDays.includes(day)) day = todayLabel;
		} catch (e) {
			if (req === devReq) devError = e instanceof Error ? e.message : String(e);
		} finally {
			if (req === devReq) devLoading = false;
		}
	}

	onMount(async () => {
		openTRCWebSocket();
		try {
			const res = await fetch('/api/devices');
			const list: {
				serverId: string;
				id: number;
				name: string;
				disabled?: boolean;
				lastFixtime?: string | null;
			}[] = res.ok ? await res.json() : [];
			devices = new Map(
				list
					.filter((d) => !d.disabled)
					.map((d) => [
						deviceRefKey({ serverId: d.serverId, deviceId: d.id }),
						{
							name: d.name,
							serverId: d.serverId,
							serverName: data.serverNames?.[d.serverId] ?? d.serverId,
							lastFixMs: d.lastFixtime ? Date.parse(d.lastFixtime) : null
						}
					])
			);
		} catch {
			/* ids still arrive from /api/pulse */
		}
		deviceChecked = true;
		mainDevice = data.user?.prefs?.mainDevice ?? null;
		if (linked && devices.has(linked)) selected = linked;
		else if (mainDevice && devices.has(mainDevice)) selected = mainDevice;
		const fleetP = loadFleet();
		if (selected) void loadDevice();
		await fleetP;
		if (!selected) {
			selected = defaultPulseDevice(ranked)?.key ?? null;
			void loadDevice();
		}
	});

	$effect(() => {
		if (!deviceChecked) return;
		pulseUrl.write({ device: selected });
	});

	// Query cost follows the layout: the routine is read only while a shown widget
	// needs it, and the detail is read again only when a part it lacks becomes wanted.
	$effect(() => {
		const key = selected;
		if (key && wantsRoutine && deviceChecked) untrack(() => void loadRoutine(key));
	});
	$effect(() => {
		// All reactive state is read first, so the check runs again when a load lands.
		const parts = wantedParts;
		const [key, ready, loading] = [selected, deviceChecked, devLoading];
		if (!key || !ready || loading || attemptedParts === null) return;
		const have = new Set(attemptedParts.split(',').filter(Boolean));
		if (
			parts
				.split(',')
				.filter(Boolean)
				.some((p) => !have.has(p))
		)
			untrack(() => void loadDevice());
	});

	const ranked = $derived(
		fleet
			.filter((r) => r.byDay.length > 0 && devices.has(r.key))
			.map((r) => {
				const closed = r.byDay.filter((c) => c.day !== todayLabel);
				return {
					key: r.key,
					ageH: r.lastFixMs === null ? Infinity : (Date.now() - r.lastFixMs) / 3_600_000,
					daysActive: closed.filter((c) => c.distanceM > 0).length,
					windowDays: closed.length,
					km: closed.reduce((a, c) => a + c.distanceM, 0) / 1000
				};
			})
	);

	function pickDevice(key: string) {
		selected = key;
		tab = 'personal';
		day = todayLabel;
		detail = null;
		devRow = null;
		void loadDevice();
	}

	function setRange(n: number) {
		if (n === range) return;
		range = n;
		void loadDevice();
	}

	async function toggleMain() {
		const next = mainDevice === selected ? null : selected;
		const res = await fetch('/api/user/prefs', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ mainDevice: next })
		});
		if (res.ok) mainDevice = next;
	}

	/** Per server, the most recently active device first. */
	const deviceGroups = $derived.by(() => {
		const m = new Map<
			string,
			{ label: string; devices: { key: string; name: string; lastFixMs: number | null }[] }
		>();
		for (const [key, d] of devices) {
			const label = d.serverName || d.serverId;
			const g = m.get(label) ?? { label, devices: [] };
			g.devices.push({ key, name: d.name, lastFixMs: d.lastFixMs });
			m.set(label, g);
		}
		for (const g of m.values()) g.devices.sort((a, b) => (b.lastFixMs ?? 0) - (a.lastFixMs ?? 0));
		return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
	});

	/** The select's options in display order, for the < > steppers. */
	const deviceOrder = $derived(deviceGroups.flatMap((g) => g.devices.map((d) => d.key)));
	const selIdx = $derived(selected ? deviceOrder.indexOf(selected) : -1);

	// ── Device tab ──────────────────────────────────────────────────────────
	const selDay = $derived(day ?? todayLabel ?? '');
	const isToday = $derived(selDay === todayLabel);

	// Live: the tail from the last pruned row, then every relay fix for the
	// selected device. LiveData is keyed by deviceRefKey, so the selected
	// (server, device) reads its own entry.
	let liveFixes = $state<LiveFix[]>([]);
	$effect(() => {
		const ref = selected ? parseDeviceRefKey(selected) : null;
		const p = ref ? $LiveData.positions?.[deviceRefKey(ref)] : undefined;
		const t = p?.fixTime ? Date.parse(p.fixTime) : NaN;
		if (!p || !Number.isFinite(t) || devLoading) return;
		const last = untrack(() => liveFixes[liveFixes.length - 1]?.t ?? devRow?.lastFixMs ?? 0);
		if (t <= last) return;
		liveFixes.push({
			t,
			lon: p.longitude,
			lat: p.latitude,
			kmh: (p.speed ?? 0) * KNOTS_TO_KMH
		});
		nowMs = Date.now();
	});
	const liveExtra = $derived(liveSeries(liveFixes));
	const series = $derived(mergeSeries(detail?.series ?? [], liveExtra));
	const lastFix = $derived(
		Math.max(
			devRow?.lastFixMs ?? devices.get(selected ?? '')?.lastFixMs ?? 0,
			liveFixes[liveFixes.length - 1]?.t ?? 0
		) || null
	);

	/** The one prop every widget gets. */
	const ctx = $derived<PulseWidgetCtx | null>(
		selected
			? {
					device: { key: selected, name: devices.get(selected)?.name ?? selected },
					tz,
					range,
					days: devDays,
					byDay: devRow?.byDay ?? [],
					todayLabel,
					day: selDay,
					isToday,
					nowMs,
					lastFixMs: lastFix,
					detail,
					routine,
					series,
					liveExtra,
					hoverTrip,
					selectDay: (d: string) => (day = d),
					setHoverTrip: (t: Trip | null) => (hoverTrip = t)
				}
			: null
	);

	// ── Layout editing ──────────────────────────────────────────────────────
	let mainEl = $state<HTMLElement>();
	let widgetsEl = $state<HTMLElement>();

	// Drag and drop (pointer events: mouse and touch). The dragged card follows the pointer by a
	// transform, so nothing reflows until the drop; the insert line shows where it will land.
	interface DragState {
		id: string;
		dx: number;
		dy: number;
		line: { left: number; top: number; width: number } | null;
	}
	let drag = $state<DragState | null>(null);
	let endDrag: ((commit: boolean) => void) | null = null;
	const AUTOSCROLL_ZONE = 90;
	const AUTOSCROLL_MAX = 22;

	/** The visible card nearest the pointer, and whether the pointer is in its lower half. */
	function dropTarget(id: string, x: number, y: number) {
		let best: { id: string; after: boolean; rect: DOMRect } | null = null;
		let bestDist = Infinity;
		for (const el of widgetsEl?.querySelectorAll<HTMLElement>('[data-wid]') ?? []) {
			if (el.dataset.wid === id || el.offsetParent === null) continue;
			const r = el.getBoundingClientRect();
			const dist = Math.hypot(
				Math.max(r.left - x, 0, x - r.right),
				Math.max(r.top - y, 0, y - r.bottom)
			);
			if (dist < bestDist) {
				bestDist = dist;
				best = { id: el.dataset.wid!, after: y > (r.top + r.bottom) / 2, rect: r };
			}
		}
		return best;
	}

	function startDrag(e: PointerEvent, id: string) {
		if (saving || drag || e.button > 0 || !mainEl) return;
		e.preventDefault();
		const scroller = mainEl;
		(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
		const [startX, startY, startScroll] = [e.clientX, e.clientY, scroller.scrollTop];
		let [px, py, raf] = [startX, startY, 0];
		let target: { id: string; after: boolean } | null = null;
		const userSelect = document.body.style.userSelect;
		document.body.style.userSelect = 'none';
		drag = { id, dx: 0, dy: 0, line: null };

		const tick = () => {
			const r = scroller.getBoundingClientRect();
			const [top, bottom] = [Math.max(r.top, 0), Math.min(r.bottom, window.innerHeight)];
			let v = 0;
			if (py < top + AUTOSCROLL_ZONE)
				v = -Math.ceil(((top + AUTOSCROLL_ZONE - py) / AUTOSCROLL_ZONE) * AUTOSCROLL_MAX);
			else if (py > bottom - AUTOSCROLL_ZONE)
				v = Math.ceil(((py - (bottom - AUTOSCROLL_ZONE)) / AUTOSCROLL_ZONE) * AUTOSCROLL_MAX);
			if (v) scroller.scrollTop += v;
			const t = dropTarget(id, px, py);
			target = t && { id: t.id, after: t.after };
			drag = {
				id,
				dx: px - startX,
				dy: py - startY + (scroller.scrollTop - startScroll),
				line: t
					? { left: t.rect.left, top: t.after ? t.rect.bottom : t.rect.top, width: t.rect.width }
					: null
			};
			raf = requestAnimationFrame(tick);
		};
		const move = (ev: PointerEvent) => ([px, py] = [ev.clientX, ev.clientY]);
		const up = () => finish(true);
		const cancel = () => finish(false);
		const key = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') finish(false);
		};
		const finish = (commit: boolean) => {
			cancelAnimationFrame(raf);
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', cancel);
			window.removeEventListener('keydown', key);
			document.body.style.userSelect = userSelect;
			endDrag = null;
			const t = target;
			drag = null;
			if (!commit || !t) return;
			const rest = shown.map((w) => w.def.id).filter((x) => x !== id);
			const at = rest.indexOf(t.id);
			if (at >= 0) draft = reorderWidget(draft, WIDGET_DEFS, id, at + (t.after ? 1 : 0));
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', cancel);
		window.addEventListener('keydown', key);
		endDrag = finish;
		raf = requestAnimationFrame(tick);
	}
	onDestroy(() => endDrag?.(false));

	function startEdit() {
		draft = saved;
		saveError = null;
		editing = true;
	}
	function cancelEdit() {
		editing = false;
		draft = null;
		saveError = null;
	}
	async function saveLayout() {
		saving = true;
		saveError = null;
		// What is sent is what is kept; the controls are disabled meanwhile.
		const sent = layoutToStore(draft, WIDGET_DEFS);
		try {
			const res = await fetch('/api/user/prefs', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ pulseWidgets: sent })
			});
			if (!res.ok) {
				const body = await res.json().catch(() => null);
				throw new Error(body?.message ?? `HTTP ${res.status}`);
			}
			saved = sent;
			editing = false;
			draft = null;
		} catch (e) {
			saveError = e instanceof Error ? e.message : String(e);
		} finally {
			saving = false;
		}
	}

	// ── All devices tab ─────────────────────────────────────────────────────
	const fleetRows = $derived.by(() => {
		const nameCount = new Map<string, number>();
		for (const d of devices.values()) nameCount.set(d.name, (nameCount.get(d.name) ?? 0) + 1);
		const lastFix = new Map(fleet.map((r) => [r.key, r.lastFixMs]));
		return fleetFigures(fleet, fleetDays, todayLabel, new Set(devices.keys()))
			.map((f) => {
				const d = devices.get(f.key)!;
				return {
					...f,
					name: d.name,
					server: (nameCount.get(d.name) ?? 0) > 1 ? d.serverName : '',
					sparkMax: Math.max(1, ...f.spark),
					live: f.km > 0,
					lastFixMs: lastFix.get(f.key) ?? d.lastFixMs
				};
			})
			.sort(
				(a, b) =>
					Number(b.live) - Number(a.live) ||
					b.todayKm - a.todayKm ||
					b.km - a.km ||
					(b.lastFixMs ?? 0) - (a.lastFixMs ?? 0) ||
					a.name.localeCompare(b.name)
			);
	});
	const movers = $derived(fleetRows.filter((d) => d.live));
	const idle = $derived(fleetRows.filter((d) => !d.live));
	const fleetSum = $derived({
		km: fleetRows.reduce((a, d) => a + d.todayKm, 0),
		moving: fleetRows.filter((d) => d.todayKm > 0).length,
		weekKm: fleetRows.reduce((a, d) => a + d.km, 0)
	});
	const busy = $derived(tab === 'personal' ? devLoading : fleetLoading);
	const err = $derived(tab === 'personal' ? devError : fleetError);
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Pulse</title>
</svelte:head>

<StatsFrame current={TOOL.href} bind:menuOpen bind:insetLeft bind:insetBottom />

<main
	class="pulse km-scroll"
	bind:this={mainEl}
	style:left="{insetLeft}px"
	style:bottom="{insetBottom}px"
>
	<div class="wrap">
		<header class="top">
			<div class="seg" role="tablist">
				<button
					role="tab"
					class:on={tab === 'personal'}
					aria-selected={tab === 'personal'}
					onclick={() => (tab = 'personal')}>Device</button
				>
				<button
					role="tab"
					class:on={tab === 'general'}
					aria-selected={tab === 'general'}
					onclick={() => (tab = 'general')}>All devices</button
				>
			</div>
			{#if tab === 'personal'}
				<div class="seg" role="group" aria-label="Range">
					{#each RANGES as n (n)}
						<button class:on={range === n} onclick={() => setRange(n)}>{n} d</button>
					{/each}
				</div>
				<div class="device-picker">
					<div class="seg step">
						<button
							aria-label="Previous device"
							title="Previous device"
							disabled={selIdx < 1}
							onclick={() => pickDevice(deviceOrder[selIdx - 1])}
							><span class="material-icons">chevron_left</span></button
						>
					</div>
					<select
						value={selected ?? ''}
						onchange={(e) => pickDevice(e.currentTarget.value)}
						aria-label="Device"
					>
						<option value="" disabled>Select a device</option>
						{#each deviceGroups as g (g.label)}
							<optgroup label={g.label}>
								{#each g.devices as d (d.key)}
									<option value={d.key}
										>{d.key === mainDevice ? '★ ' : ''}{d.name} · {d.lastFixMs === null
											? 'no fix'
											: ago(new Date(d.lastFixMs).toISOString())}</option
									>
								{/each}
							</optgroup>
						{/each}
					</select>
					<div class="seg step">
						<button
							aria-label="Next device"
							title="Next device"
							disabled={selIdx < 0 || selIdx >= deviceOrder.length - 1}
							onclick={() => pickDevice(deviceOrder[selIdx + 1])}
							><span class="material-icons">chevron_right</span></button
						>
					</div>
					{#if selected}
						<button
							class="star"
							class:on={mainDevice === selected}
							title={mainDevice === selected
								? 'Main device: Pulse opens on it. Click to unset.'
								: 'Make this your main device: Pulse opens on it'}
							onclick={toggleMain}
						>
							<span class="material-icons">{mainDevice === selected ? 'star' : 'star_border'}</span>
						</button>
					{/if}
				</div>
			{/if}
			{#if tab === 'personal' && selected}
				<div class="seg edit-seg">
					<button
						class="edit-btn"
						class:on={editing}
						aria-pressed={editing}
						title="Edit the dashboard"
						onclick={startEdit}
						disabled={editing}
						><span class="material-icons">edit</span><span class="lbl">Edit</span></button
					>
				</div>
			{/if}
			<div class="status">
				{#if busy}
					<span class="spinner"></span>
				{:else if err}
					<span class="err">{err}</span>
				{/if}
			</div>
		</header>

		{#if tab === 'personal'}
			{#if !selected}
				<p class="hint wide">
					{fleetLoading
						? 'Reading your devices…'
						: 'No device reported in the last 24 h. Pick one above.'}
				</p>
			{:else}
				{#if editing}
					<section class="card wide edit-panel" aria-label="Edit dashboard">
						<div class="card-head">
							<h3>Edit dashboard</h3>
							<div class="seg">
								<button
									onclick={() => (draft = null)}
									disabled={saving}
									title="Back to the default layout">Reset to default</button
								>
								<button onclick={cancelEdit} disabled={saving}>Cancel</button>
								<button class="on" onclick={saveLayout} disabled={saving}>Done</button>
							</div>
						</div>
						{#if saveError}
							<p class="err" role="alert">Not saved: {saveError}</p>
						{/if}
						<div class="add-head">Add widget</div>
						{#if hidden.length === 0}
							<p class="hint">Every widget is shown.</p>
						{:else}
							<div class="list">
								{#each hidden as d (d.id)}
									<button
										class="row add"
										onclick={() => (draft = addWidget(draft, WIDGET_DEFS, d.id))}
									>
										<span class="material-icons">add</span>
										<span class="rl">{d.title}<small>{d.description}</small></span>
									</button>
								{/each}
							</div>
						{/if}
					</section>
				{/if}

				{#if shown.length === 0}
					<section class="card wide">
						<div class="card-head"><h3>No widgets</h3></div>
						{#if !editing}
							<p class="hint">
								<button class="link" onclick={startEdit}>Add widget</button> to fill this page.
							</p>
						{/if}
					</section>
				{/if}

				{#snippet bar(w: PulseShownWidget)}
					{@const d = w.def}
					<div class="edit-bar">
						<span class="t">{d.title}</span>
						<div class="seg pill">
							<button
								class="grip"
								aria-label="Drag {d.title}"
								title="Drag to move"
								disabled={saving}
								onpointerdown={(e) => startDrag(e, d.id)}
								><span class="material-icons">drag_indicator</span></button
							>
							<button
								aria-label={w.full ? `Make ${d.title} column width` : `Make ${d.title} full width`}
								title={w.full
									? 'Full width: click for column width'
									: 'Column width: click for full width'}
								disabled={saving}
								onclick={() => (draft = toggleWidgetWidth(draft, WIDGET_DEFS, d.id))}
								><span class="material-icons">{w.full ? 'view_stream' : 'view_column'}</span
								></button
							>
							<button
								aria-label="Move {d.title} up"
								title="Move up"
								disabled={saving}
								onclick={() => (draft = moveWidget(draft, WIDGET_DEFS, d.id, -1))}
								><span class="material-icons">arrow_upward</span></button
							>
							<button
								aria-label="Move {d.title} down"
								title="Move down"
								disabled={saving}
								onclick={() => (draft = moveWidget(draft, WIDGET_DEFS, d.id, 1))}
								><span class="material-icons">arrow_downward</span></button
							>
							<button
								aria-label="Remove {d.title}"
								title="Remove"
								disabled={saving}
								onclick={() => (draft = removeWidget(draft, WIDGET_DEFS, d.id))}
								><span class="material-icons">close</span></button
							>
						</div>
					</div>
				{/snippet}

				<div class="widgets" bind:this={widgetsEl}>
					{#each shown as w (w.def.id)}
						{@const W = widgetComponent(w.def.id)}
						<div
							class="slot"
							class:wide={w.full}
							class:editing
							class:dragging={drag?.id === w.def.id}
							data-wid={w.def.id}
							style:transform={drag?.id === w.def.id
								? `translate(${drag.dx}px, ${drag.dy}px)`
								: null}
						>
							{#if editing}{@render bar(w)}{/if}
							{#if W && ctx}<W {ctx} />{/if}
						</div>
					{/each}
				</div>
				{#if drag?.line}
					<div
						class="drop-line"
						style:left="{drag.line.left}px"
						style:top="{drag.line.top - 2}px"
						style:width="{drag.line.width}px"
					></div>
				{/if}
			{/if}
		{:else}
			<section class="card wide fleet-sum">
				<div class="stat">
					<span>moving today</span><b>{fleetSum.moving} / {fleetRows.length}</b>
				</div>
				<div class="stat"><span>km today</span><b>{fmtKm(fleetSum.km)}</b></div>
				<div class="stat"><span>km · 7 d</span><b>{fmtKm(fleetSum.weekKm)}</b></div>
			</section>

			<section class="card wide">
				<div class="list">
					<div class="row head">
						<span class="name">device</span>
						<span class="spark-h">7 days</span>
						<span class="num">today</span>
						<span class="num">7 d</span>
					</div>
					{#each movers as d (d.key)}
						<button class="row dev" onclick={() => pickDevice(d.key)}>
							<span class="name"
								>{#if d.key === mainDevice}<span class="material-icons main">star</span
									>{/if}{d.name}{#if d.server}<small>· {d.server}</small>{/if}</span
							>
							<span class="spark">
								{#each d.spark as m, i (i)}
									<i
										class:today={fleetDays[i] === todayLabel}
										style:height="{m > 0 ? Math.max(8, (m / d.sparkMax) * 100) : 0}%"
										title="{fleetDays[i]}: {fmtDistance(m)}"
									></i>
								{/each}
							</span>
							<span class="num" class:zero={d.todayKm === 0}
								>{d.todayKm > 0 ? `${fmtKm(d.todayKm)} km` : '–'}</span
							>
							<span class="num strong">{fmtKm(d.km)} km</span>
						</button>
					{/each}
				</div>
			</section>

			{#if idle.length}
				<section class="card wide">
					<div class="card-head">
						<h3>{idle.length} idle</h3>
						<span class="muted">no movement in 7 days</span>
					</div>
					<div class="list">
						{#each idle as d (d.key)}
							<button class="row dev idle" onclick={() => pickDevice(d.key)}>
								<span class="name"
									>{d.name}{#if d.server}<small>· {d.server}</small>{/if}</span
								>
								<span class="num">
									{d.lastFixMs
										? `last seen ${ago(new Date(d.lastFixMs).toISOString())}`
										: 'no data'}
								</span>
							</button>
						{/each}
					</div>
				</section>
			{/if}
		{/if}
	</div>
</main>

<style>
	.pulse {
		position: absolute;
		top: 0;
		right: 0;
		overflow-y: auto;
		scrollbar-gutter: stable; /* same content width whether or not the tab overflows */
		background: #181818;
		color: #eee;
	}
	.wrap {
		display: grid;
		grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr);
		gap: 14px;
		max-width: 1240px;
		margin: 0 auto;
		padding: 14px 18px 28px;
	}
	.wide,
	.top {
		grid-column: 1 / -1;
	}
	/* One multi-column container: the list order is the user's, the browser only picks where
	   each column breaks, so the columns fill evenly. A full-width widget spans every column. */
	.widgets {
		grid-column: 1 / -1;
		column-width: 380px;
		column-gap: 14px;
		margin-bottom: -14px;
	}
	.slot {
		position: relative;
		break-inside: avoid;
		margin-bottom: 14px;
	}
	.slot.wide {
		column-span: all;
	}
	.slot:not(:has(*)) {
		display: none;
	}
	@media (max-width: 900px) {
		.wrap {
			grid-template-columns: minmax(0, 1fr);
			padding: 10px 10px 24px;
		}
	}

	.top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px 14px;
	}
	.device-picker {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.step button {
		display: flex;
		padding: 4px 6px;
	}
	.step button:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.device-picker select {
		min-width: 200px;
		max-width: 60vw;
		padding: 7px 8px;
		background: #232323;
		color: #eee;
		border: 1px solid #3a3a3a;
		border-radius: 8px;
		font-size: 13px;
	}
	@media (max-width: 600px) {
		.top {
			display: grid;
			grid-template-columns: auto auto 1fr;
			gap: 8px;
		}
		.device-picker {
			grid-column: 1 / -1;
		}
		.device-picker select {
			flex: 1;
			min-width: 0;
			max-width: none;
		}
		.status {
			grid-row: 1;
			grid-column: 3;
			justify-self: end;
		}
	}
	.star {
		display: flex;
		padding: 4px;
		background: none;
		border: none;
		color: #777;
		cursor: pointer;
	}
	.star.on,
	.star:hover {
		color: #facc15;
	}
	.status {
		margin-left: auto;
		display: flex;
		align-items: center;
		font-size: 12px;
	}
	.err {
		color: #f87171;
	}
	.spinner {
		width: 14px;
		height: 14px;
		border: 2px solid #555;
		border-top-color: #3b82f6;
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.row.head {
		padding: 0 10px;
		background: none;
		border: none;
		color: #8a8a8a;
		font-size: 10.5px;
		text-transform: uppercase;
		letter-spacing: 0.5px;
		cursor: default;
	}

	.fleet-sum {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 8px;
	}
	.dev .name,
	.row.head .name {
		flex: 1;
		min-width: 0;
	}
	.dev .name {
		display: flex;
		align-items: center;
		gap: 4px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.dev small {
		color: #8a8a8a;
	}
	.main {
		color: #facc15;
		font-size: 15px;
	}
	.spark,
	.spark-h {
		flex: none;
		width: 84px;
	}
	.spark {
		display: flex;
		align-items: flex-end;
		gap: 2px;
		height: 22px;
		border-bottom: 1px solid #444;
	}
	.spark i {
		flex: 1;
		background: #3b82f6;
		border-radius: 1px 1px 0 0;
		opacity: 0.75;
	}
	.spark i.today {
		background: #93c5fd;
		opacity: 1;
	}
	.num {
		min-width: 64px;
		color: #bbb;
		font-variant-numeric: tabular-nums;
		text-align: right;
		white-space: nowrap;
	}
	.num.strong {
		color: #fff;
		font-weight: 600;
	}
	.num.zero {
		color: #666;
	}
	.idle .name {
		color: #aaa;
	}

	.edit-seg {
		justify-self: start;
	}
	.top .seg button.edit-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
	}
	.top .seg .edit-btn .material-icons {
		font-size: 16px;
	}
	.edit-panel {
		border-color: #3b82f6;
	}
	.edit-panel .seg button:disabled,
	.edit-bar .seg button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.edit-panel .err {
		margin: 0 0 8px;
		font-size: 12.5px;
	}
	.add-head {
		margin-bottom: 6px;
		color: #9e9e9e;
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.6px;
		text-transform: uppercase;
	}
	.row.add .material-icons {
		color: #93c5fd;
		font-size: 18px;
	}
	.row.add .rl {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.row.add small {
		color: #8a8a8a;
		font-size: 10.5px;
	}
	.link {
		padding: 0;
		background: none;
		border: none;
		color: #93c5fd;
		font: inherit;
		cursor: pointer;
	}
	.slot.editing {
		padding-top: 14px; /* room for the controls: a column clips what pokes out above its top card */
		margin-bottom: 20px;
		outline: 1px dashed #4a5a78;
		outline-offset: 4px;
		border-radius: 10px;
	}
	.slot.dragging {
		z-index: 40;
		opacity: 0.92;
		outline-color: #3b82f6;
		box-shadow: 0 10px 30px rgba(0, 0, 0, 0.6);
	}
	.drop-line {
		position: fixed;
		z-index: 60;
		height: 4px;
		background: #3b82f6;
		border-radius: 2px;
		box-shadow: 0 0 8px #3b82f6;
		pointer-events: none;
	}
	/* The controls sit on the card's top edge, half over its border (the slot's padding holds the top half). */
	.edit-bar {
		position: absolute;
		top: 0;
		right: 12px;
		z-index: 5;
		display: flex;
		align-items: center;
		gap: 8px;
	}
	/* The title only labels a widget whose body is empty; a rendered card has its own head. */
	.edit-bar .t {
		display: none;
		min-width: 0;
		overflow: hidden;
		color: #777;
		font-size: 12px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.slot.editing:not(:has(> :not(.edit-bar))) {
		padding-top: 0;
	}
	.slot.editing:not(:has(> :not(.edit-bar))) .edit-bar {
		position: static;
		justify-content: space-between;
		padding: 2px 0;
	}
	.slot.editing:not(:has(> :not(.edit-bar))) .edit-bar .t {
		display: block;
	}
	.edit-bar .pill {
		margin-left: auto;
		background: #1b1b1b;
		box-shadow: 0 1px 6px rgba(0, 0, 0, 0.5);
	}
	.edit-bar .pill button {
		display: inline-flex;
		padding: 2px 5px;
	}
	.edit-bar .material-icons {
		font-size: 17px;
	}
	.edit-bar .grip {
		cursor: grab;
		touch-action: none;
	}
	.slot.dragging .grip {
		cursor: grabbing;
	}
</style>
