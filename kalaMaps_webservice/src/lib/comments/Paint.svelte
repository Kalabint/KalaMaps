<!-- The paint of a comment over its picture: fills the box it is put in. -->
<script lang="ts">
	import { strokePath, type Point } from '$lib/shared/comments';

	let { strokes }: { strokes: Point[][] } = $props();
</script>

<svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
	{#each strokes as line, i (i)}
		<path d={strokePath(line)} stroke="var(--km-surface-deep)" stroke-width="7" />
		<path d={strokePath(line)} stroke="var(--km-text-strong)" stroke-width="3.5" />
	{/each}
</svg>

<style>
	svg {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		fill: none;
		stroke-linecap: round;
		stroke-linejoin: round;
		pointer-events: none;
	}

	path {
		vector-effect: non-scaling-stroke;
	}
</style>
