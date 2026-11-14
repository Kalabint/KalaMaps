<!--
  A car's OBD figures for a range of days: latest readings, fuel, battery and
  engine. Renders nothing for a device that sends no engine data, so the device
  overview (Pulse) can carry it for every device.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { nextLocalDay } from '$lib/utils/pulseWindow';
	import { isoLocal, whenLabel } from '$lib/utils/dateLabels';
	import { localMidnight, niceStep } from '$lib/utils/pulseCurves';
	import type { VehicleData, VehicleDay } from '$lib/server/storage/vehicle';

	let {
		device,
		from,
		to,
		today
	}: {
		/** deviceRefKey of the device. */
		device: string;
		/** First and last local day of the range, inclusive. */
		from: string;
		to: string;
		today: string | null;
	} = $props();

	const tz = browser ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
	const DAY_MS = 86_400_000;

	type Tab = 'overview' | 'fuel' | 'battery' | 'engine';
	const TABS: { key: Tab; text: string }[] = [
		{ key: 'overview', text: 'Overview' },
		{ key: 'fuel', text: 'Fuel' },
		{ key: 'battery', text: 'Battery' },
		{ key: 'engine', text: 'Engine' }
	];

	let tab = $state<Tab>('overview');
	let vehicle = $state<VehicleData | null>(null);
	/** The days `vehicle` was read for. */
	let shown = $state<{ from: string; to: string } | null>(null);
	let error = $state<string | null>(null);

	let vehicleReq = 0;
	/** Device `vehicle` belongs to: another device's figures must not show while its own load. */
	let vehicleOf: string | null = null;
	async function loadVehicle(key: string, a: string, b: string) {
		const req = ++vehicleReq;
		error = null;
		if (vehicleOf !== key) vehicle = null;
		try {
			const qs = new URLSearchParams({
				device: key,
				tz,
				from: new Date(localMidnight(a)).toISOString(),
				to: new Date(localMidnight(nextLocalDay(tz, b))).toISOString()
			});
			const res = await fetch(`/api/vehicle?${qs}`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const body: VehicleData = await res.json();
			if (req !== vehicleReq) return;
			vehicle = body;
			vehicleOf = key;
			loadedAt = Date.now();
			shown = { from: a, to: b };
			picked = null;
		} catch (e) {
			if (req === vehicleReq) error = e instanceof Error ? e.message : String(e);
		}
	}

	$effect(() => {
		const [k, a, b] = [device, from, to];
		if (!k || !a || !b) return;
		untrack(() => void loadVehicle(k, a, b));
	});

	// Per-day series, one slot per local day of `shown`; a day without rows is null.
	const dayList = $derived.by(() => {
		const out: string[] = [];
		if (!shown) return out;
		for (
			let t = Date.parse(`${shown.from}T00:00:00Z`);
			t <= Date.parse(`${shown.to}T00:00:00Z`);
			t += DAY_MS
		) {
			out.push(new Date(t).toISOString().slice(0, 10));
		}
		return out;
	});
	const byDay = $derived(new Map((vehicle?.days ?? []).map((d) => [d.day, d])));
	const rows = $derived(dayList.map((l) => byDay.get(l) ?? null));
	const col = (f: (d: VehicleDay) => number | null): Series => rows.map((r) => (r ? f(r) : null));
	const present = (s: Series) => s.filter((v): v is number => v !== null);

	const fmt = (v: number | null | undefined, dp = 0) =>
		v === null || v === undefined
			? '–'
			: v.toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });
	const capOf = (f: (d: VehicleDay) => (string | null)[]) => (i: number) => {
		const d = rows[i];
		return (d && f(d).filter(Boolean).join(' · ')) || 'no data';
	};
	const shortDay = (i: number) =>
		new Date(`${dayList[i]}T12:00:00`).toLocaleDateString(undefined, {
			weekday: 'short',
			day: 'numeric',
			month: 'short'
		});

	// ── Overview ────────────────────────────────────────────────────────────
	const latest = $derived(vehicle?.latest ?? null);

	/** A reading is fresh this long; its value fades towards STALE_OPACITY by STALE_MS (log time). */
	const FRESH_MS = 10 * 60_000;
	const STALE_MS = 24 * 3_600_000;
	const STALE_OPACITY = 0.5;
	/** When the page last loaded a window: the clock readings are aged against. */
	let loadedAt = $state(Date.now());
	function freshness(at: number | null | undefined): number {
		if (at == null) return 1;
		const k =
			Math.log(Math.max(loadedAt - at, FRESH_MS) / FRESH_MS) / Math.log(STALE_MS / FRESH_MS);
		return 1 - (1 - STALE_OPACITY) * Math.min(1, k);
	}
	const stale = (at: number | null | undefined) => at != null && loadedAt - at > FRESH_MS;
	const faults = $derived(latest?.dtc != null && latest.dtc > 0);
	const driven = $derived.by(() => {
		const hi = present(col((d) => d.odoMax));
		const lo = present(col((d) => d.odoMin));
		return hi.length && lo.length ? Math.max(...hi) - Math.min(...lo) : null;
	});

	// ── Fuel ────────────────────────────────────────────────────────────────
	const refuelDays = $derived([
		...new Set(
			(vehicle?.refuels ?? [])
				.map((r) => dayList.indexOf(isoLocal(new Date(r.t))))
				.filter((i) => i >= 0)
		)
	]);
	/** Newest first. L/100 km: litres added at that refuel over the km since the one before. */
	const fills = $derived.by(() => {
		const rs = vehicle?.refuels ?? [];
		return rs
			.map((r, i) => {
				const prev = rs[i - 1];
				const km = prev && r.odo !== null && prev.odo !== null ? r.odo - prev.odo : null;
				const added = r.after - r.before;
				const per100 = vehicle?.unit === 'L' && km !== null && km > 0 ? (added / km) * 100 : null;
				return { r, added, per100 };
			})
			.reverse();
	});

	// ── Charts ──────────────────────────────────────────────────────────────
	type Series = (number | null)[];
	type Layer =
		| { kind: 'range'; lo: Series; hi: Series; color: string }
		| { kind: 'line' | 'dots' | 'bars'; v: Series; color: string };
	interface Chart {
		title: string;
		unit: string;
		layers: Layer[];
		/** Fixed y bounds; an unset one is fitted to the data. */
		min?: number;
		max?: number;
		/** Day indexes to mark with a vertical line. */
		marks?: number[];
		legend: { color: string; text: string }[];
		/** The figures of day `i`. */
		cap: (i: number) => string;
	}

	const CH = 190;
	const ML = 42;
	const MR = 12;
	const MT = 22;
	const MB = 28;

	let W = $state(640);
	/** Day under the mouse, and the last day tapped; both highlight in every chart. */
	let hover = $state<number | null>(null);
	let picked = $state<number | null>(null);
	const cur = $derived(hover ?? picked);

	function geom(c: Chart) {
		const vals: number[] = [];
		for (const l of c.layers) {
			for (const s of l.kind === 'range' ? [l.lo, l.hi] : [l.v]) vals.push(...present(s));
		}
		if (!vals.length) return null;
		let lo = c.min ?? Math.min(...vals);
		let hi = c.max ?? Math.max(...vals);
		const pad = (hi - lo || 1) * 0.08;
		if (c.min === undefined) lo -= pad;
		if (c.max === undefined) hi += pad;
		const step = niceStep(hi - lo);
		lo = c.min ?? Math.floor(lo / step) * step;
		hi = c.max ?? Math.ceil(hi / step) * step;
		const ticks: number[] = [];
		for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(v);
		const n = Math.max(1, dayList.length);
		const w = Math.max(200, W) - ML - MR;
		return {
			width: w + ML + MR,
			ticks,
			dp: [0, 1, 2].find((d) => Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) < 1e-9) ?? 2,
			bw: w / n,
			every: Math.max(1, Math.ceil(44 / (w / n))),
			x: (i: number) => ML + ((i + 0.5) * w) / n,
			y: (v: number) => MT + (1 - (v - lo) / (hi - lo)) * (CH - MT - MB)
		};
	}

	/** Consecutive non-null slots, so a missing day breaks the line. */
	function runs(s: Series): number[][] {
		const out: number[][] = [];
		s.forEach((v, i) => {
			if (v === null) return;
			if (i > 0 && s[i - 1] !== null) out[out.length - 1].push(i);
			else out.push([i]);
		});
		return out;
	}

	function dayAt(e: PointerEvent): number {
		const r = (e.currentTarget as SVGElement).getBoundingClientRect();
		const bw = (r.width - ML - MR) / Math.max(1, dayList.length);
		return Math.min(dayList.length - 1, Math.max(0, Math.floor((e.clientX - r.left - ML) / bw)));
	}

	const COLORS = {
		band: '#3b82f6',
		line: '#e5e7eb',
		good: '#4ade80',
		warn: '#f59e0b',
		hot: '#fb923c',
		oil: '#a78bfa',
		cool: '#60a5fa'
	};

	const fuelChart = $derived.by((): Chart | null => {
		const unit = vehicle?.unit;
		if (!unit) return null;
		const litres = unit === 'L';
		const layers: Layer[] = [];
		if (litres) {
			layers.push({
				kind: 'range',
				lo: col((d) => d.fuelLMin),
				hi: col((d) => d.fuelLMax),
				color: COLORS.band
			});
		}
		layers.push({
			kind: 'line',
			v: col((d) => (litres ? d.fuelL : d.fuelPct)),
			color: COLORS.line
		});
		return {
			title: litres ? 'Fuel level, litres' : 'Fuel level, per cent',
			unit,
			min: 0,
			max: litres ? undefined : 100,
			layers,
			marks: refuelDays,
			legend: [
				{ color: COLORS.line, text: 'last of the day' },
				...(litres ? [{ color: COLORS.band, text: 'day min to max' }] : []),
				{ color: COLORS.warn, text: 'refuel' }
			],
			cap: capOf((d) =>
				litres
					? [
							d.fuelL === null ? null : `${fmt(d.fuelL, 1)} L at the end`,
							d.fuelLMin === null || d.fuelLMax === null
								? null
								: `${fmt(d.fuelLMin, 1)} to ${fmt(d.fuelLMax, 1)} L`
						]
					: [d.fuelPct === null ? null : `${fmt(d.fuelPct)} % at the end`]
			)
		};
	});

	const batteryChart = $derived.by(
		(): Chart => ({
			title: 'Battery voltage',
			unit: 'V',
			layers: [
				{
					kind: 'range',
					lo: col((d) => d.parkedMin),
					hi: col((d) => d.parkedMax),
					color: COLORS.band
				},
				{ kind: 'line', v: col((d) => d.parkedMedian), color: COLORS.line },
				{ kind: 'dots', v: col((d) => d.runningMax), color: COLORS.good }
			],
			legend: [
				{ color: COLORS.band, text: 'parked min to max' },
				{ color: COLORS.line, text: 'parked median' },
				{ color: COLORS.good, text: 'running max' }
			],
			cap: capOf((d) => [
				d.parkedMin === null || d.parkedMax === null
					? null
					: `parked ${fmt(d.parkedMin, 2)} to ${fmt(d.parkedMax, 2)} V (median ${fmt(d.parkedMedian, 2)})`,
				d.runningMin === null || d.runningMax === null
					? null
					: `running ${fmt(d.runningMin, 2)} to ${fmt(d.runningMax, 2)} V`
			])
		})
	);

	const engineCharts = $derived.by((): Chart[] => [
		{
			title: 'Coolant and oil, daily maximum, °C',
			unit: '°C',
			layers: [
				{ kind: 'line', v: col((d) => d.coolantMax), color: COLORS.hot },
				{ kind: 'line', v: col((d) => d.oilMax), color: COLORS.oil }
			],
			legend: [
				{ color: COLORS.hot, text: 'coolant' },
				{ color: COLORS.oil, text: 'oil' }
			],
			cap: capOf((d) => [
				d.coolantMax === null ? null : `coolant ${fmt(d.coolantMax)} °C`,
				d.oilMax === null ? null : `oil ${fmt(d.oilMax)} °C`
			])
		},
		{
			title: 'Ambient, daily range, °C',
			unit: '°C',
			layers: [
				{
					kind: 'range',
					lo: col((d) => d.ambientMin),
					hi: col((d) => d.ambientMax),
					color: COLORS.cool
				}
			],
			legend: [{ color: COLORS.cool, text: 'min to max' }],
			cap: capOf((d) => [
				d.ambientMin === null || d.ambientMax === null
					? null
					: `${fmt(d.ambientMin)} to ${fmt(d.ambientMax)} °C`
			])
		},
		{
			title: 'Engine hours per day',
			unit: 'h',
			min: 0,
			layers: [{ kind: 'bars', v: col((d) => d.engineH), color: COLORS.band }],
			legend: [{ color: COLORS.band, text: 'engine on' }],
			cap: capOf((d) => [d.engineH === null ? null : `${fmt(d.engineH, 1)} h`])
		},
		{
			title: 'Eco score',
			unit: '/ 10',
			min: 0,
			max: 10,
			layers: [{ kind: 'line', v: col((d) => d.eco), color: COLORS.good }],
			legend: [{ color: COLORS.good, text: 'mean while driving' }],
			cap: capOf((d) => [d.eco === null ? null : `${fmt(d.eco, 2)} of 10`])
		}
	]);
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Vehicle</title>
</svelte:head>

{#snippet chart(c: Chart)}
	{@const g = geom(c)}
	<div class="chart">
		<div class="card-head"><h3>{c.title}</h3></div>
		{#if !g}
			<p class="hint">No data in this range.</p>
		{:else}
			<div class="cap">
				{#if cur !== null}
					<b>{shortDay(cur)}</b><span>{c.cap(cur)}</span>
				{:else}
					{#each c.legend as l (l.text)}
						<span class="lg"><i style:background={l.color}></i>{l.text}</span>
					{/each}
				{/if}
			</div>
			<div class="cw" bind:clientWidth={W}>
				<svg
					width={g.width}
					height={CH}
					role="img"
					aria-label={c.title}
					onpointerdown={(e) => (picked = dayAt(e))}
					onpointermove={(e) => {
						// A mouse reads the day under it; a finger picks while it is down.
						if (e.pointerType === 'mouse') hover = dayAt(e);
						else if (e.buttons) picked = dayAt(e);
					}}
					onpointerleave={() => (hover = null)}
				>
					{#each g.ticks as v (v)}
						<line class="grid" x1={ML} x2={g.width - MR} y1={g.y(v)} y2={g.y(v)} />
						<text class="tick" x={ML - 6} y={g.y(v) + 3} text-anchor="end">{fmt(v, g.dp)}</text>
					{/each}
					<text class="tick" x={ML - 6} y={MT - 12} text-anchor="end">{c.unit}</text>
					{#each dayList as d, i (d)}
						{#if i % g.every === 0}
							<text class="tick" x={g.x(i)} y={CH - 14} text-anchor="middle"
								>{Number(d.slice(8))}</text
							>
						{/if}
						{#if i === 0 || d.endsWith('-01')}
							<text class="tick" x={g.x(i)} y={CH - 3} text-anchor="middle"
								>{new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short' })}</text
							>
						{/if}
					{/each}
					{#if cur !== null}
						<rect class="hl" x={g.x(cur) - g.bw / 2} y={MT} width={g.bw} height={CH - MT - MB} />
					{/if}
					{#each c.marks ?? [] as i (i)}
						<line class="mark" x1={g.x(i)} x2={g.x(i)} y1={MT} y2={CH - MB} stroke={COLORS.warn} />
					{/each}
					{#each c.layers as l, li (li)}
						{#if l.kind === 'range'}
							{#each l.lo as lo, i (i)}
								{@const hi = l.hi[i]}
								{#if lo !== null && hi !== null}
									{@const w = Math.max(2, Math.min(10, g.bw * 0.6))}
									<rect
										x={g.x(i) - w / 2}
										y={g.y(hi)}
										width={w}
										height={Math.max(2, g.y(lo) - g.y(hi))}
										fill={l.color}
										fill-opacity="0.45"
									/>
								{/if}
							{/each}
						{:else if l.kind === 'bars'}
							{#each l.v as v, i (i)}
								{#if v !== null}
									{@const w = Math.max(2, Math.min(14, g.bw * 0.7))}
									<rect
										x={g.x(i) - w / 2}
										y={g.y(v)}
										width={w}
										height={Math.max(1, g.y(0) - g.y(v))}
										fill={l.color}
										fill-opacity="0.85"
									/>
								{/if}
							{/each}
						{:else}
							{#if l.kind === 'line'}
								{#each runs(l.v) as run (run[0])}
									<path
										class="series"
										d={run
											.map(
												(i, k) => `${k ? 'L' : 'M'}${g.x(i).toFixed(1)},${g.y(l.v[i]!).toFixed(1)}`
											)
											.join('')}
										stroke={l.color}
									/>
								{/each}
							{/if}
							{#each l.v as v, i (i)}
								{#if v !== null}
									<circle
										cx={g.x(i)}
										cy={g.y(v)}
										r={l.kind === 'dots' ? 2.8 : 1.8}
										fill={l.color}
									/>
								{/if}
							{/each}
						{/if}
					{/each}
				</svg>
			</div>
		{/if}
	</div>
{/snippet}

{#if vehicle?.obd}
	<div class="vp">
		<div class="seg" role="tablist" aria-label="Vehicle figures">
			{#each TABS as t (t.key)}
				<button
					role="tab"
					class:on={tab === t.key}
					aria-selected={tab === t.key}
					onclick={() => (tab = t.key)}>{t.text}</button
				>
			{/each}
		</div>

		{#if tab === 'overview'}
			<div class="card" role="tabpanel" aria-label="Overview">
				{#if latest}
					<div class="card-head">
						<h3>Latest</h3>
						{#if latest.canAt !== null}<span class="muted"
								>engine data {whenLabel(latest.canAt, today)}</span
							>{/if}
					</div>
				{/if}
				<div class="tiles">
					{#snippet age(at: number | null | undefined)}
						{#if stale(at)}<small class="age">{whenLabel(at!, today)}</small>{/if}
					{/snippet}
					<div class="tile" style:--fresh={freshness(latest?.times.odo)}>
						<span>odometer</span><b>{fmt(latest?.odo)}<small>km</small></b>
						{@render age(latest?.times.odo)}
					</div>
					<div class="tile" style:--fresh={freshness(latest?.times.service)}>
						<span>to next service</span><b>{fmt(latest?.service)}<small>km</small></b>
						{@render age(latest?.times.service)}
					</div>
					<div class="tile" class:alert={faults} style:--fresh={freshness(latest?.times.dtc)}>
						<span>fault codes</span><b>{fmt(latest?.dtc)}</b>
						{#if latest?.milKm != null && latest.milKm > 0}<small
								>warning lamp on for {fmt(latest.milKm)} km</small
							>{/if}
						{@render age(latest?.times.dtc)}
					</div>
					<div class="tile" style:--fresh={freshness(latest?.times.fuel)}>
						<span>fuel</span>
						{#if latest?.fuelL != null}
							<b>{fmt(latest.fuelL, 1)}<small>L</small></b>
							{#if latest.fuelPct !== null}<small>{fmt(latest.fuelPct)} %</small>{/if}
						{:else}
							<b>{fmt(latest?.fuelPct)}<small>{latest?.fuelPct == null ? '' : '%'}</small></b>
						{/if}
						{@render age(latest?.times.fuel)}
					</div>
					<div class="tile" style:--fresh={freshness(latest?.at)}>
						<span>battery</span><b>{fmt(latest?.volts, 2)}<small>V</small></b>
						{#if latest?.ignition != null}<small>{latest.ignition ? 'ignition on' : 'parked'}</small
							>{/if}
						{@render age(latest?.at)}
					</div>
					<div class="tile" style:--fresh={freshness(latest?.times.coolant)}>
						<span>coolant</span><b>{fmt(latest?.coolant)}<small>°C</small></b>
						{@render age(latest?.times.coolant)}
					</div>
					<div class="tile">
						<span>driven</span><b>{fmt(driven)}<small>km</small></b>
						{#if dayList.length}<small>{shortDay(0)} – {shortDay(dayList.length - 1)}</small>{/if}
					</div>
				</div>
			</div>
		{:else if tab === 'fuel'}
			<div class="panel" role="tabpanel" aria-label="Fuel">
				<div class="card">
					{#if fuelChart}
						{@render chart(fuelChart)}
					{:else}
						<p class="hint">No fuel data in this range.</p>
					{/if}
				</div>
				{#if fills.length}
					{@const dp = vehicle.unit === 'L' ? 1 : 0}
					<div class="card">
						<div class="card-head">
							<h3>Refuels</h3>
						</div>
						<div class="scroll-x">
							<table>
								<thead>
									<tr>
										<th>When</th>
										<th>Added</th>
										<th class="opt">Level</th>
										<th>Odometer</th>
										{#if vehicle.unit === 'L'}<th
												title="litres added over the km since the refuel before"
												>L/100 km fill-to-fill</th
											>{/if}
									</tr>
								</thead>
								<tbody>
									{#each fills as f (f.r.t)}
										{@const approx = f.r.estimated ? '≈ ' : ''}
										<tr
											title={f.r.estimated ? 'level estimated from the per cent gauge' : undefined}
										>
											<td>{whenLabel(f.r.t, today)}</td>
											<td>{approx}+{fmt(f.added, dp)} {vehicle.unit}</td>
											<td class="opt">
												{approx}{fmt(f.r.before, dp)} to {fmt(f.r.after, dp)}
												{vehicle.unit}
											</td>
											<td>{f.r.odo === null ? '–' : `${fmt(f.r.odo)} km`}</td>
											{#if vehicle.unit === 'L'}
												<td>{f.per100 === null ? '–' : `${approx}${fmt(f.per100, 1)}`}</td>
											{/if}
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					</div>
				{:else if fuelChart}
					<p class="hint">No refuel in this range.</p>
				{/if}
			</div>
		{:else if tab === 'battery'}
			<div class="card" role="tabpanel" aria-label="Battery">
				{@render chart(batteryChart)}
			</div>
		{:else}
			<div class="engine" role="tabpanel" aria-label="Engine">
				{#each engineCharts as c (c.title)}
					<section class="card">{@render chart(c)}</section>
				{/each}
			</div>
		{/if}
	</div>
{:else if error && !vehicle}
	<p class="hint">{error}</p>
{/if}

<style>
	/* A full-width row of the overview grid it sits in. */
	.vp {
		grid-column: 1 / -1;
		display: flex;
		flex-direction: column;
		gap: 14px;
		min-width: 0;
	}

	.seg {
		display: flex;
		align-self: flex-start;
		gap: 2px;
		background: #232323;
		border: 1px solid #3a3a3a;
		border-radius: 8px;
		padding: 2px;
	}
	.seg button {
		background: none;
		border: none;
		color: #9e9e9e;
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		padding: 6px 11px;
		border-radius: 6px;
		cursor: pointer;
	}
	.seg button.on {
		background: #3b82f6;
		color: #fff;
	}
	@media (max-width: 600px) {
		.seg {
			align-self: stretch;
		}
		.seg button {
			flex: 1;
			padding: 6px 4px;
		}
	}

	.card {
		min-width: 0;
		padding: 12px 14px;
		background: #222;
		border: 1px solid #353535;
		border-radius: 10px;
	}
	.card-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 4px 8px;
		margin-bottom: 8px;
	}
	h3 {
		margin: 0;
		color: #a8a8a8;
		font-size: 12px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.6px;
	}
	.muted {
		color: #8f8f8f;
		font-size: 12.5px;
	}
	.hint {
		margin: 4px 0;
		color: #888;
		font-size: 13px;
	}

	.panel {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
		gap: 12px;
	}
	@media (max-width: 600px) {
		.tiles {
			grid-template-columns: 1fr 1fr;
		}
	}
	.tile {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 0;
		padding: 12px 14px;
		background: #282828;
		border: 1px solid #323232;
		border-radius: 9px;
	}
	.tile span {
		color: #b0b0b0;
		font-size: 12.5px;
	}
	.tile b {
		color: #f2f2f2;
		font-size: 24px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	/* The reading fades with its age (--fresh); label and time stay readable. */
	.tile > :not(span):not(.age) {
		opacity: var(--fresh, 1);
	}
	.tile small {
		color: #b0b0b0;
		font-size: 12.5px;
		font-weight: 400;
	}
	.tile b small {
		margin-left: 4px;
		font-size: 13px;
	}
	.tile .age {
		color: #8f8f8f;
		font-size: 12px;
	}
	.tile.alert b {
		color: #f87171;
	}

	.engine {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 14px;
	}
	@media (max-width: 900px) {
		.engine {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	.chart {
		min-width: 0;
	}
	.cap {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 12px;
		min-height: 18px;
		color: #a8a8a8;
		font-size: 12.5px;
		font-variant-numeric: tabular-nums;
	}
	.cap b {
		color: #fff;
	}
	.cap .lg {
		display: flex;
		align-items: center;
		gap: 5px;
	}
	.cap .lg i {
		width: 9px;
		height: 9px;
		border-radius: 2px;
	}
	.cw {
		width: 100%;
		user-select: none;
	}
	svg {
		display: block;
		touch-action: pan-y;
	}
	.grid {
		stroke: #333;
		stroke-width: 1;
	}
	.tick {
		fill: #9a9a9a;
		font-size: 11px;
		font-variant-numeric: tabular-nums;
	}
	.hl {
		fill: #3b82f6;
		opacity: 0.14;
	}
	.mark {
		stroke-width: 1;
		stroke-dasharray: 3 3;
		opacity: 0.8;
	}
	.series {
		fill: none;
		stroke-width: 1.8;
		stroke-linejoin: round;
	}

	.scroll-x {
		overflow-x: auto;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 12.5px;
		font-variant-numeric: tabular-nums;
	}
	th {
		padding: 0 10px 6px 0;
		color: #9a9a9a;
		font-size: 11.5px;
		font-weight: 600;
		text-align: left;
		text-transform: uppercase;
		letter-spacing: 0.5px;
	}
	td {
		padding: 7px 10px 7px 0;
		border-top: 1px solid #333;
		white-space: nowrap;
	}
	@media (max-width: 520px) {
		.opt {
			display: none;
		}
	}
</style>
