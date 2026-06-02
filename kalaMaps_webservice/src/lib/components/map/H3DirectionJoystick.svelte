<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { angleToBin } from '$lib/stores/h3HeatmapStore';

	/** Currently active direction bin (0–11), or null for all directions. */
	export let value: number | null = null;

	const dispatch = createEventDispatcher<{ change: { bin: number | null } }>();

	const SECTORS: { label: string; angle: number }[] = [
		{ label: 'N', angle: 0 },
		{ label: 'NE', angle: 45 },
		{ label: 'E', angle: 90 },
		{ label: 'SE', angle: 135 },
		{ label: 'S', angle: 180 },
		{ label: 'SW', angle: 225 },
		{ label: 'W', angle: 270 },
		{ label: 'NW', angle: 315 }
	];

	/** Build an SVG donut-sector path for a compass direction.
	 *  compassAngle: 0=N, 90=E, 180=S, 270=W.
	 *  r1/r2: inner/outer radius in a 100×100 viewBox.
	 *  gap: degrees trimmed from each edge so sectors don't touch.
	 */
	function sectorPath(compassAngle: number, r1: number, r2: number, gap = 4): string {
		// SVG y-axis is inverted; compass 0°=N maps to SVG angle -90°
		const toRad = (deg: number) => ((deg - 90) * Math.PI) / 180;
		const a1 = toRad(compassAngle - 22.5 + gap / 2);
		const a2 = toRad(compassAngle + 22.5 - gap / 2);
		const ox1 = 50 + r2 * Math.cos(a1),
			oy1 = 50 + r2 * Math.sin(a1);
		const ox2 = 50 + r2 * Math.cos(a2),
			oy2 = 50 + r2 * Math.sin(a2);
		const ix1 = 50 + r1 * Math.cos(a2),
			iy1 = 50 + r1 * Math.sin(a2);
		const ix2 = 50 + r1 * Math.cos(a1),
			iy2 = 50 + r1 * Math.sin(a1);
		return `M${ox1},${oy1} A${r2},${r2},0,0,1,${ox2},${oy2} L${ix1},${iy1} A${r1},${r1},0,0,0,${ix2},${iy2} Z`;
	}

	/** Midpoint of a sector for label placement. */
	function labelPos(compassAngle: number, r = 37): [number, number] {
		const rad = ((compassAngle - 90) * Math.PI) / 180;
		return [50 + r * Math.cos(rad), 50 + r * Math.sin(rad)];
	}

	function select(bin: number | null) {
		dispatch('change', { bin });
	}
</script>

<svg
	viewBox="0 0 100 100"
	width="110"
	height="110"
	style="display:block; cursor:pointer;"
	aria-label="Direction filter"
>
	{#each SECTORS as s (s.angle)}
		{@const bin = angleToBin(s.angle)}
		{@const active = bin === value}
		{@const [lx, ly] = labelPos(s.angle)}
		<!-- svelte-ignore a11y-click-events-have-key-events -->
		<!-- svelte-ignore a11y-no-static-element-interactions -->
		<path
			d={sectorPath(s.angle, 20, 48)}
			fill={active ? '#4a90e2' : '#2d2d2d'}
			stroke="#1a1a1a"
			stroke-width="0.5"
			on:click={() => select(active ? null : bin)}
		>
			<title>{s.label} ({s.angle}°)</title>
		</path>
		<text
			x={lx}
			y={ly + 1.5}
			text-anchor="middle"
			dominant-baseline="middle"
			font-size="8"
			font-family="sans-serif"
			fill={active ? '#fff' : '#aaa'}
			pointer-events="none"
			font-weight={active ? '700' : '400'}
		>
			{s.label}
		</text>
	{/each}

	<!-- Centre "All" button -->
	<!-- svelte-ignore a11y-click-events-have-key-events -->
	<!-- svelte-ignore a11y-no-static-element-interactions -->
	<circle
		cx="50"
		cy="50"
		r="18"
		fill={value === null ? '#4a90e2' : '#2d2d2d'}
		stroke="#1a1a1a"
		stroke-width="0.5"
		on:click={() => select(null)}
	/>
	<text
		x="50"
		y="51"
		text-anchor="middle"
		dominant-baseline="middle"
		font-size="7"
		font-family="sans-serif"
		fill={value === null ? '#fff' : '#aaa'}
		pointer-events="none"
		font-weight={value === null ? '700' : '400'}
	>
		All
	</text>
</svg>
