<!-- How far the device has driven toward the track a first corridor needs. -->
<script lang="ts">
	import { drivenKm, MIN_CORRIDOR_KM, NO_TRACK } from '$lib/utils/flybyCorridor';

	/** The fly state's trail. */
	export let trail: readonly { km: number }[];

	const max = MIN_CORRIDOR_KM * 1000;
	$: value = Math.min(max, Math.max(0, drivenKm(trail) * 1000));
</script>

<span class="track-progress">
	<span>{NO_TRACK}</span>
	<progress {value} {max} aria-label="Distance driven towards enough track"></progress>
	<!-- floored, so the full figure shows only once it is reached -->
	<span>{Math.floor(value + 1e-6)} / {max} m</span>
</span>

<style>
	.track-progress {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	progress {
		width: 80px;
		height: 6px;
		accent-color: var(--km-accent, #4a90e2);
	}
</style>
