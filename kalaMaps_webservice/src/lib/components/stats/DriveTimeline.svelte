<!--
  A device's whole history as one strip of day bars (newest at the right) that
  picks a day range: tap a day, tap a second day to extend to it, drag with a
  mouse, tap a month label for the month, or use a preset. Bar height is
  relative activity (queryDriveTimeline), not km.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { fullDate } from '$lib/utils/dateLabels';

	let {
		days,
		today,
		from = $bindable(),
		to = $bindable()
	}: {
		/** [YYYY-MM-DD, activity] for active days, ascending. */
		days: [string, number][];
		today: string;
		/** Selected first and last day, inclusive. */
		from: string;
		to: string;
	} = $props();

	const DW = 6;
	const BAR_H = 52;
	const LABEL_H = 18;
	const DAY_MS = 86_400_000;

	const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
	const label = (ms: number) => new Date(ms).toISOString().slice(0, 10);

	/** Every day from the first active one to today. */
	const all = $derived.by(() => {
		const first = days.length ? utc(days[0][0]) : utc(today);
		const out: string[] = [];
		for (let t = first; t <= utc(today); t += DAY_MS) out.push(label(t));
		return out;
	});
	const activity = $derived(new Map(days));
	const scale = $derived(Math.sqrt(Math.max(1, ...days.map(([, n]) => n))));
	const months = $derived(
		all.flatMap((d, i) =>
			d.endsWith('-01') || i === 0
				? [{ i, day: d, text: monthText(d, i === 0 || d.slice(5, 7) === '01') }]
				: []
		)
	);
	const i0 = $derived(Math.max(0, all.indexOf(from)));
	const i1 = $derived(all.includes(to) ? all.indexOf(to) : all.length - 1);
	const activeDays = $derived(days.filter(([d]) => d >= from && d <= to).length);

	let scroller = $state<HTMLDivElement>();
	let pending = $state<number | null>(null);
	let dragFrom: number | null = null;
	let dragged = false;

	function monthText(day: string, withYear: boolean): string {
		const d = new Date(`${day}T12:00:00`);
		return d.toLocaleDateString(
			undefined,
			withYear ? { month: 'short', year: 'numeric' } : { month: 'short' }
		);
	}

	function pick(a: number, b: number): void {
		from = all[Math.min(a, b)];
		to = all[Math.max(a, b)];
	}

	/** offsetX is relative to whichever rect was hit, so measure from the svg. */
	function dayAt(e: MouseEvent): number {
		const x = e.clientX - (e.currentTarget as SVGSVGElement).getBoundingClientRect().left;
		return Math.min(all.length - 1, Math.max(0, Math.floor(x / DW)));
	}

	function onDown(e: PointerEvent): void {
		if (e.pointerType !== 'mouse' || e.button !== 0) return;
		dragFrom = dayAt(e);
		dragged = false;
	}
	function onMove(e: PointerEvent): void {
		if (dragFrom === null || !(e.buttons & 1)) return;
		const i = dayAt(e);
		if (i !== dragFrom) dragged = true;
		if (dragged) pick(dragFrom, i);
	}
	function onClick(e: MouseEvent): void {
		const wasDrag = dragged;
		dragFrom = null;
		dragged = false;
		if (wasDrag) {
			pending = null;
			return;
		}
		const i = dayAt(e);
		if (pending !== null && pending !== i) {
			pick(pending, i);
			pending = null;
		} else {
			pick(i, i);
			pending = i;
		}
	}

	/**
	 * A vertical wheel pans the strip sideways (a mouse can't drag it: drag picks
	 * a range). Non-passive so it can preventDefault, but only while the strip can
	 * still move that way; at either end the wheel reaches the page. deltaX is
	 * left to the browser, which already scrolls it.
	 */
	function wheelPan(node: HTMLElement) {
		const LINE_PX = 16;
		const onWheel = (e: WheelEvent) => {
			if (e.ctrlKey || e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
			const unit =
				e.deltaMode === WheelEvent.DOM_DELTA_LINE
					? LINE_PX
					: e.deltaMode === WheelEvent.DOM_DELTA_PAGE
						? node.clientWidth
						: 1;
			const max = node.scrollWidth - node.clientWidth;
			const dx = e.deltaY * unit;
			if ((dx < 0 && node.scrollLeft <= 0) || (dx > 0 && node.scrollLeft >= max - 1)) return;
			e.preventDefault();
			node.scrollLeft += dx;
		};
		node.addEventListener('wheel', onWheel, { passive: false });
		return { destroy: () => node.removeEventListener('wheel', onWheel) };
	}

	function month(i: number): void {
		const start = all[i];
		const next = new Date(`${start}T00:00:00Z`);
		next.setUTCMonth(next.getUTCMonth() + 1);
		const end = Math.min(utc(today), next.getTime() - DAY_MS);
		from = start;
		to = label(end);
		pending = null;
	}

	const PRESETS: { key: string; text: string; range: () => [string, string] }[] = [
		{ key: '7', text: '7 d', range: () => [label(utc(today) - 6 * DAY_MS), today] },
		{ key: '30', text: '30 d', range: () => [label(utc(today) - 29 * DAY_MS), today] },
		{ key: 'year', text: 'This year', range: () => [`${today.slice(0, 4)}-01-01`, today] },
		{ key: 'all', text: 'All', range: () => [all[0], today] }
	];
	function preset(p: (typeof PRESETS)[number]): void {
		[from, to] = p.range();
		pending = null;
		void reveal();
	}
	const presetOn = (p: (typeof PRESETS)[number]) => {
		const [a, b] = p.range();
		return a === from && b === to;
	};

	/** Scroll so the selection's end is in view. */
	async function reveal(): Promise<void> {
		await tick();
		if (!scroller) return;
		const end = (i1 + 1) * DW;
		if (end > scroller.scrollLeft + scroller.clientWidth || end < scroller.scrollLeft + DW) {
			scroller.scrollLeft = end - scroller.clientWidth + 2 * DW;
		}
	}

	$effect(() => {
		if (all.length && scroller) void reveal();
	});
</script>

<div class="tl">
	<div class="tl-head">
		<div class="seg" role="group" aria-label="Range presets">
			{#each PRESETS as p (p.key)}
				<button class:on={presetOn(p)} onclick={() => preset(p)}>{p.text}</button>
			{/each}
		</div>
		<span class="sel">
			{from === to ? fullDate(from) : `${fullDate(from)} – ${fullDate(to)}`}
			<span class="muted">· {activeDays} active {activeDays === 1 ? 'day' : 'days'}</span>
		</span>
		{#if pending !== null}<span class="muted">tap another day to extend</span>{/if}
	</div>
	<div class="tl-scroll km-scroll" bind:this={scroller} use:wheelPan>
		<svg
			width={all.length * DW}
			height={BAR_H + LABEL_H}
			role="slider"
			aria-label="Day range"
			aria-valuemin={0}
			aria-valuemax={all.length - 1}
			aria-valuenow={i1}
			tabindex="0"
			onpointerdown={onDown}
			onpointermove={onMove}
			onclick={onClick}
			onkeydown={() => {}}
		>
			<rect class="band" x={i0 * DW} y="0" width={(i1 - i0 + 1) * DW} height={BAR_H} />
			{#each all as d, i (d)}
				{@const n = activity.get(d) ?? 0}
				{#if n > 0}
					{@const h = Math.max(2, (Math.sqrt(n) / scale) * (BAR_H - 4))}
					<rect
						class="bar"
						class:on={i >= i0 && i <= i1}
						x={i * DW}
						y={BAR_H - h}
						width={DW - 1}
						height={h}
					/>
				{/if}
			{/each}
			{#each months as m (m.day)}
				<line class="tick" x1={m.i * DW} x2={m.i * DW} y1={0} y2={BAR_H + 4} />
				<text
					class="month"
					x={m.i * DW + 3}
					y={BAR_H + 14}
					role="button"
					tabindex="-1"
					onclick={(e) => {
						e.stopPropagation();
						month(m.i);
					}}
					onkeydown={() => {}}>{m.text}</text
				>
			{/each}
		</svg>
	</div>
</div>

<style>
	.tl {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.tl-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 12px;
	}
	.sel {
		font-size: 13px;
		color: #eee;
	}
	.muted {
		color: #777;
		font-size: 12px;
	}
	.tl-scroll {
		overflow-x: auto;
		overflow-y: hidden;
	}
	svg {
		display: block;
		cursor: pointer;
		user-select: none;
		touch-action: pan-x;
	}
	svg:focus {
		outline: none;
	}
	.band {
		fill: rgba(59, 130, 246, 0.14);
	}
	.bar {
		fill: #5a5a5a;
	}
	.bar.on {
		fill: #3b82f6;
	}
	.tick {
		stroke: #3a3a3a;
	}
	.month {
		fill: #9e9e9e;
		font-size: 11px;
		cursor: pointer;
	}
	.month:hover {
		fill: #fff;
	}
</style>
