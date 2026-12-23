<!-- theme-lint: data colour (gauge drawn over the map) -->
<script lang="ts">
	/** First match wins, so a value on a shared limit takes the lower sector. */
	export let sectors: { lo: number; hi: number; color: string }[];
	/** Sector limits are percent of the scale rather than values. */
	export let percents = false;
	export let value: number;
	export let max: number;
	export let text: string;
	export let label = '';

	// Arc, needle and colour stop at the ends of the scale; the printed text does not.
	$: clamped = Math.min(Math.max(value, 0), max);
	$: share = clamped / max;
	$: sectorValue = percents ? share * 100 : clamped;
	$: color = sectors.find((s) => sectorValue >= s.lo && sectorValue <= s.hi)?.color;
</script>

<!-- CSS transitions move the dial, so a new value costs a few attribute writes, not one per frame -->
<svg viewBox="0 0 200 100" preserveAspectRatio="xMidYMid meet" width="100%" height="100%">
	<path class="track" d="M50,80L20,80A80,80,0,0,1,180,80L150,80A50,50,0,0,0,50,80Z" />
	<path
		class="arc"
		d="M35,80A65,65,0,0,1,165,80"
		pathLength="1"
		style:--offset={1 - share}
		style:stroke={color}
	/>
	<path class="needle" d="M50,78L50,82L-75,80Z" style:--angle="{share * 180}deg" />
	<text class="reading" x="100" y="78.43">{text}</text>
	<text class="unit" x="100" y="91.43">{label}</text>
	<text x="35" y="91.43">0</text>
	<text x="165" y="91.43">{max}</text>
</svg>

<style>
	svg {
		overflow: hidden;
		/* fitted to n^0.48, a fast start and a long settle */
		--move: 660ms cubic-bezier(0, 0.239, 0.131, 0.581);
	}

	.track {
		fill: #edebeb;
	}

	.arc {
		fill: none;
		stroke-width: 30;
		/* a gap twice the path, so no second dash reaches the far end */
		stroke-dasharray: 1 2;
		stroke-dashoffset: var(--offset);
		transition:
			stroke-dashoffset var(--move),
			stroke var(--move);
	}

	.needle {
		fill: #ff0000;
		transform: rotate(var(--angle));
		transform-origin: 100px 80px;
		transition: transform var(--move);
	}

	text {
		fill: #ffffff;
		font: 10px Arial;
		text-anchor: middle;
	}

	.reading {
		font: bold 16px Arial;
	}

	.reading,
	.unit {
		transition: fill-opacity var(--move);
	}

	/* what a dial that appears runs up from; after the rules above so that it overrides them */
	@starting-style {
		.arc {
			stroke-dashoffset: 1;
		}

		.needle {
			transform: rotate(0deg);
		}

		.reading,
		.unit {
			fill-opacity: 0;
		}
	}
</style>
