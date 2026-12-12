<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'vehicle',
		title: 'Vehicle',
		description:
			'OBD figures of a car: readings, fuel, battery and engine. Blank for other devices.',
		area: 'main',
		needs: [],
		defaultOn: true,
		order: 20,
		wide: true
	};
</script>

<script lang="ts">
	import VehiclePanel from '$lib/components/stats/VehiclePanel.svelte';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const device = $derived(ctx.device.key);
	const hasDays = $derived(ctx.days.length > 0);
	const from = $derived(ctx.days[0]);
	const to = $derived(ctx.days[ctx.days.length - 1]);
	const today = $derived(ctx.todayLabel);
</script>

<!--
	VehiclePanel fetches /api/vehicle itself, so it is only mounted while this widget is shown.
	It gets primitives from deriveds: ctx is rebuilt on every hover, day pick and live fix, and a
	prop read through ctx would re-run its effect (a new request, and the picked day cleared).
-->
{#if hasDays}
	<VehiclePanel {device} {from} {to} {today} />
{/if}
