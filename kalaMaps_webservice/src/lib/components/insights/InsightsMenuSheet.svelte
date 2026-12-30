<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import MenuSheet from '../MenuSheet.svelte';
	import StatsToolMenu from './InsightsToolMenu.svelte';

	/** href of the tool page hosting the sheet: forwarded to StatsToolMenu. */
	export let current: string;

	const dispatch = createEventDispatcher();
</script>

<MenuSheet onclose={() => dispatch('close')}>
	<StatsToolMenu {current} on:close />
</MenuSheet>
