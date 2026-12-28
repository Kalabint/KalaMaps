<script lang="ts">
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import StatsFrame from '$lib/components/stats/StatsFrame.svelte';
	import '$lib/components/pulse/widgets.css';
	import { WIDGET_DEFS, widgetComponent } from '$lib/components/pulse/registry';
	import {
		addWidget,
		buildPlan,
		columnCount,
		hiddenWidgets,
		dropIndexFor,
		revealScroll,
		shouldMeasureOnMount,
		measureState,
		remeasureNeeded,
		moveWidget,
		needsRoutine,
		partsParam,
		removeWidget,
		reorderWidget,
		resolveLayout,
		toggleWidgetWidth,
		unionNeeds
	} from '$lib/components/pulse/layout';
	import { persistLayout } from '$lib/components/pulse/save';
	import type { MeasureState } from '$lib/components/pulse/layout';
	import type {
		DayCell,
		Detail,
		FleetDayCell,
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
	import { extendSeries, liveSeries, mergeSeries, type LiveFix } from '$lib/utils/pulseLive';
	import { fmtDistance } from '$lib/utils/route_eta.js';
	import { ago } from '$lib/utils/settingsPage';
	import { urlSlice } from '$lib/utils/urlState';
	import { defaultPulseDevice, fleetFigures, fleetLoadWanted } from '$lib/utils/pulseWindow';
	import { fmtKm } from '$lib/utils/pulseCurves';
	import type { FrontendDevice } from '../layout-helpers';

	let {
		data
	}: {
		data: {
			serverNames?: Record<string, string>;
			authorizedDevices?: FrontendDevice[];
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

	interface DeviceRow<C extends FleetDayCell = DayCell> {
		key: string;
		deviceId: number;
		byDay: C[];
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
	/** The fleet read has landed once, so opening the All devices tab again does not repeat it. */
	let fleetLoaded = $state(false);
	let fleetDays = $state<string[]>([]);
	let todayLabel = $state<string | null>(null);
	let fleet = $state<DeviceRow<FleetDayCell>[]>([]);

	let devLoading = $state(false);
	let devError = $state<string | null>(null);
	let devDays = $state<string[]>([]);
	let devRow = $state<DeviceRow | null>(null);
	let detail = $state<Detail | null>(null);
	/** Its own request: the routine's multi-week trip query must not hold up the other cards. */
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

	function lastFixOf(byDay: FleetDayCell[]): number | null {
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

	/** Plain, not state: blocks a second read while one is in flight (the same guard shape as loadRoutine). */
	let fleetBusy = false;
	async function loadFleet() {
		if (fleetBusy || fleetLoaded) return;
		fleetBusy = true;
		fleetLoading = true;
		fleetError = null;
		try {
			const body = await fetchPulse(7);
			fleetDays = body.days ?? [];
			todayLabel = body.today ?? null;
			fleet = (body.devices ?? []).map((d: DeviceRow<FleetDayCell>) => ({
				...d,
				lastFixMs: lastFixOf(d.byDay)
			}));
			fleetLoaded = true;
		} catch (e) {
			fleetError = e instanceof Error ? e.message : String(e);
		} finally {
			fleetBusy = false;
			fleetLoading = false;
		}
	}

	let devReq = 0;
	// The tiles follow the page's range: keyed on device AND range, so a pair
	// already loaded is not fetched again when either alone repeats.
	let routineBusy = $state(false);
	let routineReq = 0;
	let routineKey: string | null = null;
	async function loadRoutine(key: string, days: number) {
		const rk = `${key}|${days}`;
		if (routineKey === rk) return;
		routineKey = rk;
		routine = null;
		const req = ++routineReq;
		routineBusy = true;
		try {
			const res = await fetch(
				`/api/pulse/routine?${new URLSearchParams({ tz, device: key, days: String(days) })}`
			);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const body = (await res.json()) as Routine;
			if (req === routineReq) routine = body;
		} catch {
			// The five cards stay hidden; a later load may retry.
			if (req === routineReq) routineKey = null;
		} finally {
			if (req === routineReq) routineBusy = false;
		}
	}
	async function loadDevice() {
		const key = selected;
		if (!key) return;
		const req = ++devReq;
		devLoading = true;
		liveExtra = [];
		liveLast = null;
		devError = null;
		if (wantsRoutine) void loadRoutine(key, range);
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
			const tail = (detail?.tail ?? []).map(([t, lon, lat, kmh]) => ({ t, lon, lat, kmh }));
			liveExtra = liveSeries(tail);
			liveLast = tail[tail.length - 1] ?? null;
			nowMs = Date.now();
			if (!day || !devDays.includes(day)) day = todayLabel;
		} catch (e) {
			if (req === devReq) devError = e instanceof Error ? e.message : String(e);
		} finally {
			if (req === devReq) devLoading = false;
		}
	}

	/** The picker's devices, from the page's own load or from a fresh read. */
	function takeDevices(list: readonly FrontendDevice[]) {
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
	}

	/** The link's device, else the user's own main one, if the list has it. */
	const namedDevice = () =>
		[linked, mainDevice].find((key): key is string => !!key && devices.has(key)) ?? null;

	onMount(async () => {
		openTRCWebSocket();
		mainDevice = data.user?.prefs?.mainDevice ?? null;
		// The page's load has listed the devices: the figures are asked for beside the
		// fresh list, not after it.
		takeDevices(data.authorizedDevices ?? []);
		const early = namedDevice();
		let fleetRead: Promise<void> | null = null;
		if (early) {
			selected = early;
			deviceChecked = true;
			void loadDevice();
		} else {
			fleetRead = loadFleet();
		}
		try {
			const res = await fetch('/api/devices');
			if (res.ok) takeDevices(await res.json());
		} catch {
			/* the list of the page's load stays */
		}
		deviceChecked = true;
		// Changed by the user in between, or the named device is still there: done.
		if (early && (selected !== early || devices.has(early))) {
			if (fleetLoadWanted(selected, tab === 'general', fleetLoaded)) void loadFleet();
			return;
		}
		const named = namedDevice();
		if (named) {
			selected = named;
			void loadDevice();
		}
		// The fleet read waits for the moment it is read: with no device selected it
		// picks the default, and the All devices tab lists it. A Device tab load with
		// a selected device does not pay for it (fleetLoadWanted).
		if (!named) {
			await (fleetRead ?? loadFleet());
			selected = defaultPulseDevice(ranked)?.key ?? null;
			if (selected) void loadDevice();
		} else if (fleetLoadWanted(selected, tab === 'general', fleetLoaded)) {
			void loadFleet();
		}
	});

	/** Tab switch: opening All devices reads the fleet list once, if it is not read yet. */
	function showTab(t: 'personal' | 'general') {
		tab = t;
		if (fleetLoadWanted(selected, t === 'general', fleetLoaded)) void loadFleet();
	}

	$effect(() => {
		if (!deviceChecked) return;
		pulseUrl.write({ device: selected });
	});

	// Query cost follows the layout: the routine is read only while a shown widget
	// needs it, for the current range, and the detail is read again only when a
	// part it lacks becomes wanted.
	$effect(() => {
		const [key, days] = [selected, range];
		if (key && wantsRoutine && deviceChecked) untrack(() => void loadRoutine(key, days));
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
	// Of those fixes only the newest and the series they sum to are kept.
	let liveLast = $state.raw<LiveFix | null>(null);
	let liveExtra = $state.raw<[number, number][]>([]);
	$effect(() => {
		const ref = selected ? parseDeviceRefKey(selected) : null;
		const p = ref ? $LiveData.positions?.[deviceRefKey(ref)] : undefined;
		const t = p?.fixTime ? Date.parse(p.fixTime) : NaN;
		if (!p || !Number.isFinite(t) || devLoading) return;
		const prev = untrack(() => liveLast);
		if (t <= (prev?.t ?? untrack(() => devRow?.lastFixMs) ?? 0)) return;
		const fix = { t, lon: p.longitude, lat: p.latitude, kmh: (p.speed ?? 0) * KNOTS_TO_KMH };
		if (prev)
			liveExtra = extendSeries(
				untrack(() => liveExtra),
				prev,
				fix
			);
		liveLast = fix;
		nowMs = Date.now();
	});
	const series = $derived(mergeSeries(detail?.series ?? [], liveExtra));
	const lastFix = $derived(
		Math.max(devRow?.lastFixMs ?? devices.get(selected ?? '')?.lastFixMs ?? 0, liveLast?.t ?? 0) ||
			null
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

	// ── Columns ─────────────────────────────────────────────────────────────
	let mainEl = $state<HTMLElement>();
	let widgetsEl = $state<HTMLElement>();
	let widgetsWidth = $state(0);
	/** Before the container is measured: the page's own cap and padding. */
	const estimatedWidth = () =>
		mainEl ? Math.min(1240, mainEl.clientWidth) - (window.innerWidth <= 900 ? 20 : 36) : 0;
	const colCount = $derived(columnCount(widgetsWidth || estimatedWidth()));
	/**
	 * Card heights as last measured. They change only at the events below, so the column split
	 * stays put while the page is read: a day pick, a hover or a live fix re-flows cards inside
	 * their column and never moves one to another.
	 */
	let heights = $state<Record<string, number>>({});
	const plan = $derived(buildPlan(shown, heights, colCount));

	function measureHeights() {
		// While the container is unmounted (another tab) the last measurements and split are kept.
		if (!widgetsEl) {
			measureSkipped = true;
			return;
		}
		measureSkipped = false;
		const next: Record<string, number> = {};
		for (const el of widgetsEl.querySelectorAll<HTMLElement>('[data-wid]'))
			next[el.dataset.wid!] = el.offsetHeight;
		const same =
			Object.keys(next).length === Object.keys(heights).length &&
			Object.entries(next).every(([k, v]) => heights[k] === v);
		if (!same) heights = next;
	}
	let pendingMeasure: Promise<void> = Promise.resolve();
	function remeasure() {
		pendingMeasure = tick().then(measureHeights);
		return pendingMeasure;
	}
	// The recompute events: the layout (edit, drop, width, reset, add, remove), the device or
	// range, the column count (resize) and the container mounting (the tab switched to) all
	// re-measure, but only once the device's data has settled, so never from empty cards; until
	// then the previous split stays. The data settling re-measures too.
	const settled = $derived(!!selected && !devLoading && detail !== null && !routineBusy);
	let lastState: MeasureState | null = null;
	/** A live drag defers re-measuring (a re-split under the pointer); finish() runs it. */
	let dragLive = false;
	let measureDeferred = false;
	/** A measurement came due while the container was gone (another tab): done when it returns. */
	let measureSkipped = false;
	/** A card dropped before the data settled: revealed after the settle, not at an interim position. */
	let pendingReveal: string | null = null;
	$effect(() => {
		const [mounted, ok] = [!!widgetsEl, settled];
		if (
			shouldMeasureOnMount(
				untrack(() => measureSkipped),
				mounted,
				ok
			)
		) {
			if (dragLive) measureDeferred = true;
			else void remeasure();
		}
	});
	$effect(() => {
		const next = measureState(shown, editing, colCount, selected, range, settled);
		untrack(() => {
			if (remeasureNeeded(lastState, next)) {
				if (dragLive) measureDeferred = true;
				else void remeasure();
			}
			lastState = next;
		});
	});
	// A drop made while the data was loading is revealed once the settle's re-split has rendered.
	$effect(() => {
		if (!settled) return;
		untrack(() => {
			const id = pendingReveal;
			pendingReveal = null;
			if (id && !dragLive) void revealMoved(id);
		});
	});
	// A drag does not outlive the mode, device, range or tab it started in.
	$effect(() => {
		void [editing, selected, range, tab, saving];
		untrack(() => {
			pendingReveal = null;
			endDrag?.(false);
		});
	});

	// ── Layout editing ──────────────────────────────────────────────────────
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
	const DRAG_THRESHOLD_PX = 6;
	const AUTOSCROLL_ZONE = 90;
	const AUTOSCROLL_PX_PER_S = 900;

	/**
	 * The visible card nearest the pointer and whether the pointer is in its lower half.
	 * The dragged card's own slot counts too, at the rect it had before the drag (`own`).
	 */
	function dropTarget(id: string, x: number, y: number, own: DOMRect) {
		let best: { id: string; after: boolean; rect: DOMRect } | null = null;
		let bestDist = Infinity;
		for (const el of widgetsEl?.querySelectorAll<HTMLElement>('[data-wid]') ?? []) {
			if (el.offsetParent === null) continue;
			const r = el.dataset.wid === id ? own : el.getBoundingClientRect();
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

	/**
	 * The insert line: on the pointer side of the card under the pointer (top half = before it,
	 * bottom half = after it), as wide as that card, and none for a drop that changes nothing.
	 */
	function insertLine(id: string, t: { id: string; after: boolean; rect: DOMRect }) {
		return dropIndexFor(
			shown.map((w) => w.def.id),
			id,
			t
		) === null
			? null
			: { left: t.rect.left, top: t.after ? t.rect.bottom : t.rect.top, width: t.rect.width };
	}

	function startDrag(e: PointerEvent, id: string) {
		if (saving || endDrag || e.button > 0 || e.ctrlKey || e.metaKey || !mainEl) return;
		e.preventDefault();
		const scroller = mainEl;
		const handle = e.currentTarget as HTMLElement;
		const pid = e.pointerId;
		handle.setPointerCapture?.(pid);
		const [startX, startY, scrollAtDown] = [e.clientX, e.clientY, scroller.scrollTop];
		let [px, py, raf, last] = [startX, startY, 0, 0];
		let live = false;
		let [startScroll, own] = [0, new DOMRect()];
		let target: { id: string; after: boolean } | null = null;
		const userSelect = document.body.style.userSelect;
		document.body.style.userSelect = 'none';

		// Past the threshold the drag is live: the card follows, auto-scroll may start.
		const goLive = () => {
			live = true;
			dragLive = true;
			startScroll = scroller.scrollTop;
			own = widgetsEl!.querySelector<HTMLElement>(`[data-wid="${id}"]`)!.getBoundingClientRect();
			drag = { id, dx: 0, dy: 0, line: null };
			last = performance.now();
			raf = requestAnimationFrame(tick);
		};
		const tick = (now: number) => {
			const dt = Math.min(0.05, (now - last) / 1000);
			last = now;
			const r = scroller.getBoundingClientRect();
			const [top, bottom] = [Math.max(r.top, 0), Math.min(r.bottom, window.innerHeight)];
			let v = 0;
			if (py < top + AUTOSCROLL_ZONE) v = -(top + AUTOSCROLL_ZONE - py) / AUTOSCROLL_ZONE;
			else if (py > bottom - AUTOSCROLL_ZONE)
				v = (py - (bottom - AUTOSCROLL_ZONE)) / AUTOSCROLL_ZONE;
			if (v) scroller.scrollTop += Math.max(-1, Math.min(1, v)) * AUTOSCROLL_PX_PER_S * dt;
			const scrolled = scroller.scrollTop - startScroll;
			const ownNow = new DOMRect(own.x, own.y - scrolled, own.width, own.height);
			const t = dropTarget(id, px, py, ownNow);
			target = t && { id: t.id, after: t.after };
			drag = {
				id,
				dx: px - startX,
				// The card keeps its grip under the pointer: scroll since the press counts, from the press.
				dy: py - startY + (scroller.scrollTop - scrollAtDown),
				line: t ? insertLine(id, t) : null
			};
			raf = requestAnimationFrame(tick);
		};
		// Only the pointer that started the drag steers it.
		const move = (ev: PointerEvent) => {
			if (ev.pointerId !== pid) return;
			if (ev.buttons === 0) return finish(false);
			[px, py] = [ev.clientX, ev.clientY];
			if (!live && Math.hypot(px - startX, py - startY) > DRAG_THRESHOLD_PX) goLive();
		};
		const up = (ev: PointerEvent) => ev.pointerId === pid && finish(true);
		const cancel = (ev: PointerEvent) => ev.pointerId === pid && finish(false);
		const lost = () => finish(false);
		const blur = () => finish(false);
		const key = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') finish(false);
		};
		const finish = (commit: boolean) => {
			cancelAnimationFrame(raf);
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', cancel);
			window.removeEventListener('keydown', key);
			window.removeEventListener('blur', blur);
			handle.removeEventListener('lostpointercapture', lost);
			handle.releasePointerCapture?.(pid);
			document.body.style.userSelect = userSelect;
			endDrag = null;
			const [t, wasLive] = [target, live];
			drag = null;
			dragLive = false;
			if (measureDeferred) {
				measureDeferred = false;
				if (settled) void remeasure();
			}
			if (!commit || !wasLive || !t) return;
			const index = dropIndexFor(
				shown.map((w) => w.def.id),
				id,
				t
			);
			if (index === null) return;
			draft = reorderWidget(draft, WIDGET_DEFS, id, index);
			void revealMoved(id);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', cancel);
		window.addEventListener('keydown', key);
		window.addEventListener('blur', blur);
		handle.addEventListener('lostpointercapture', lost);
		endDrag = finish;
	}
	onDestroy(() => endDrag?.(false));

	/** The card that was just dropped: marked briefly, and scrolled into view if the split moved it away. */
	let movedId = $state<string | null>(null);
	let movedTimer: ReturnType<typeof setTimeout> | undefined;
	async function revealMoved(id: string) {
		if (!settled) {
			pendingReveal = id;
			return;
		}
		await tick();
		await pendingMeasure;
		await tick();
		// Only the latest reveal clears the mark; nulling first restarts the CSS animation.
		clearTimeout(movedTimer);
		movedId = null;
		await tick();
		movedId = id;
		const el = widgetsEl?.querySelector<HTMLElement>(`[data-wid="${id}"]`);
		const box = mainEl?.getBoundingClientRect();
		const r = el?.getBoundingClientRect();
		const block = el && r && box ? revealScroll(r, box, window.innerHeight) : null;
		if (block) el!.scrollIntoView({ block, behavior: 'smooth' });
		movedTimer = setTimeout(() => (movedId = null), 1600);
	}

	/** Up or down; the layout re-splits, so focus goes back to the same control of the same card. */
	async function moveBy(id: string, dir: -1 | 1) {
		draft = moveWidget(draft, WIDGET_DEFS, id, dir);
		await tick();
		await pendingMeasure;
		await tick();
		widgetsEl
			?.querySelector<HTMLElement>(`[data-wid="${id}"] [data-action="${dir < 0 ? 'up' : 'down'}"]`)
			?.focus();
	}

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
	/** Done, and the header Edit button while editing: save, then leave; on a failure stay and say so. */
	async function saveLayout() {
		if (saving) return;
		saving = true;
		saveError = null;
		const r = await persistLayout(draft, WIDGET_DEFS);
		if (r.ok) {
			saved = r.stored;
			editing = false;
			draft = null;
		} else saveError = r.error;
		saving = false;
	}
	/** Restore default layout: saves the default (null) and leaves edit mode in one step. */
	function resetLayout() {
		draft = null;
		return saveLayout();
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
					onclick={() => showTab('personal')}>Device</button
				>
				<button
					role="tab"
					class:on={tab === 'general'}
					aria-selected={tab === 'general'}
					onclick={() => showTab('general')}>All devices</button
				>
			</div>
			{#if tab === 'personal'}
				<div class="seg range-seg" role="group" aria-label="Range">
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
						class="km-select"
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
						title={editing ? 'Save the layout and leave edit mode' : 'Edit the dashboard'}
						onclick={editing ? saveLayout : startEdit}
						disabled={saving}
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
									onclick={resetLayout}
									disabled={saving}
									title="Save the default layout and leave edit mode">Reset to default</button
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
										disabled={saving}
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
								tabindex="-1"
								aria-hidden="true"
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
								data-action="up"
								title="Move up"
								disabled={saving}
								onclick={() => moveBy(d.id, -1)}
								><span class="material-icons">arrow_upward</span></button
							>
							<button
								aria-label="Move {d.title} down"
								data-action="down"
								title="Move down"
								disabled={saving}
								onclick={() => moveBy(d.id, 1)}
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

				{#snippet card(w: PulseShownWidget)}
					{@const W = widgetComponent(w.def.id)}
					<div
						class="slot"
						class:wide={w.full}
						class:editing
						class:dragging={drag?.id === w.def.id}
						class:moved={movedId === w.def.id}
						data-wid={w.def.id}
						style:transform={drag?.id === w.def.id ? `translate(${drag.dx}px, ${drag.dy}px)` : null}
					>
						{#if editing}{@render bar(w)}{/if}
						{#if W && ctx}<W {ctx} />{/if}
					</div>
				{/snippet}

				<div class="widgets" bind:this={widgetsEl} bind:clientWidth={widgetsWidth}>
					{#each plan as block (block.key)}
						{#if block.kind === 'full'}
							{@render card(block.item)}
						{:else}
							<div class="cols" data-block={block.key}>
								{#each block.columns as col, ci (ci)}
									<div class="col">
										{#each col as w (w.def.id)}
											{@render card(w)}
										{/each}
									</div>
								{/each}
							</div>
						{/if}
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
					<span>moving today</span><b
						>{fleetLoaded ? `${fleetSum.moving} / ${fleetRows.length}` : '–'}</b
					>
				</div>
				<div class="stat"><span>km today</span><b>{fleetLoaded ? fmtKm(fleetSum.km) : '–'}</b></div>
				<div class="stat">
					<span>km · 7 d</span><b>{fleetLoaded ? fmtKm(fleetSum.weekKm) : '–'}</b>
				</div>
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
		background: var(--km-surface-deep);
		color: var(--km-text);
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
	/* The widgets are cut into blocks at each full-width card; a block is a row of flex columns
	   whose split is computed in script (buildPlan) from measured heights and kept until the
	   layout, the device, the column count or the data changes. */
	.widgets {
		grid-column: 1 / -1;
		margin-bottom: -14px;
	}
	.cols {
		display: flex;
		align-items: flex-start;
		gap: 14px;
	}
	.col {
		flex: 1 1 0;
		min-width: 0;
	}
	.slot {
		position: relative;
		margin-bottom: 14px;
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
	/* The look and the default width come from .km-select (app.css). Device names
	   run long, so this one keeps a cap on how wide the control may grow. */
	.device-picker select {
		max-width: 60vw;
	}
	@media (max-width: 600px) {
		.top {
			display: grid;
			grid-template-columns: auto auto 1fr;
			gap: 8px;
		}
		/* The Edit button shares the range's line: the tabs and the range already fill
		   the first one at this width, so the button had nowhere to sit and fell to a
		   line of its own. */
		.range-seg {
			grid-row: 2;
			grid-column: 1;
		}
		.edit-seg {
			grid-row: 2;
			grid-column: 2;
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
		color: var(--km-text-faint-2);
		cursor: pointer;
	}
	.star.on,
	.star:hover {
		color: var(--km-yellow);
	}
	.status {
		margin-left: auto;
		display: flex;
		align-items: center;
		font-size: 12px;
	}
	.err {
		color: var(--km-danger);
	}
	.spinner {
		width: 14px;
		height: 14px;
		border: 2px solid var(--km-border-strong);
		border-top-color: var(--km-primary);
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
		color: var(--km-text-faint);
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
		color: var(--km-text-faint);
	}
	.main {
		color: var(--km-yellow);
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
		border-bottom: 1px solid var(--km-border);
	}
	.spark i {
		flex: 1;
		background: var(--km-primary);
		border-radius: 1px 1px 0 0;
		opacity: 0.75;
	}
	.spark i.today {
		background: var(--km-primary-hi);
		opacity: 1;
	}
	.num {
		min-width: 64px;
		color: var(--km-text-4);
		font-variant-numeric: tabular-nums;
		text-align: right;
		white-space: nowrap;
	}
	.num.strong {
		color: var(--km-text-strong);
		font-weight: 600;
	}
	.num.zero {
		color: var(--km-text-faint-3);
	}
	.idle .name {
		color: var(--km-text-5);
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
		border-color: var(--km-primary);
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
		color: var(--km-text-muted);
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.6px;
		text-transform: uppercase;
	}
	.row.add .material-icons {
		color: var(--km-link);
		font-size: 18px;
	}
	.row.add .rl {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.row.add small {
		color: var(--km-text-faint);
		font-size: 10.5px;
	}
	.link {
		padding: 0;
		background: none;
		border: none;
		color: var(--km-link);
		font: inherit;
		cursor: pointer;
	}
	.slot.editing {
		padding-top: 14px; /* room for the controls: a column clips what pokes out above its top card */
		margin-bottom: 20px;
		outline: 1px dashed var(--km-blue-line);
		outline-offset: 4px;
		border-radius: 10px;
	}
	.slot.moved {
		animation: moved-fade 1.5s ease-out;
	}
	@keyframes moved-fade {
		from {
			box-shadow:
				0 0 0 3px var(--km-primary),
				0 0 22px var(--km-primary);
		}
		to {
			box-shadow:
				0 0 0 3px transparent,
				0 0 0 transparent;
		}
	}
	.slot.dragging {
		z-index: 40;
		opacity: 0.92;
		outline-color: var(--km-primary);
		box-shadow: 0 10px 30px var(--km-shadow-60);
	}
	.drop-line {
		position: fixed;
		z-index: 60;
		height: 4px;
		background: var(--km-primary);
		border-radius: 2px;
		box-shadow: 0 0 8px var(--km-primary);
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
		color: var(--km-text-faint-2);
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
		background: var(--km-surface-sunk);
		box-shadow: 0 1px 6px var(--km-shadow-50);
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
