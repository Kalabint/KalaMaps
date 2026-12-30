<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import MenuSheet from '../MenuSheet.svelte';
	import InsightsToolMenu from './InsightsToolMenu.svelte';

	/** href of the tool page hosting the sheet: forwarded to InsightsToolMenu. */
	export let current: string;

	const dispatch = createEventDispatcher();
</script>

<MenuSheet onclose={() => dispatch('close')}>
	<InsightsToolMenu {current} on:close />
</MenuSheet>
