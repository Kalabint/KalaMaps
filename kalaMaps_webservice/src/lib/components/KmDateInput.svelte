<script lang="ts" module>
	/**
	 * The default earliest date. The library's own default is (current year - 20),
	 * which creeps forward a year at a time.
	 */
	export const DATE_FLOOR = new Date(1980, 0, 1);
</script>

<script lang="ts">
	import { DateInput } from 'date-picker-svelte';
	import { localDayText, isoText } from '$lib/utils/dateField';

	let {
		value = $bindable(null),
		dateOnly = false,
		name,
		id,
		placeholder,
		disabled = false,
		required = false,
		min = DATE_FLOOR,
		max,
		dynamicPositioning = true,
		closeOnSelection = false
	}: {
		value?: Date | null;
		/** Day only (no time field). Otherwise date and time to the minute. */
		dateOnly?: boolean;
		/**
		 * Posts the value with a form: the local day as YYYY-MM-DD when dateOnly,
		 * else the instant as ISO. "" when empty.
		 */
		name?: string;
		id?: string;
		placeholder?: string;
		disabled?: boolean;
		required?: boolean;
		min?: Date;
		/** Left out, the library's own default applies: 31 Dec of the current year. */
		max?: Date;
		dynamicPositioning?: boolean;
		closeOnSelection?: boolean;
	} = $props();

	// DateInput is a legacy-mode component, and bind:value on a $bindable() prop does
	// not reliably reach it. It binds to a local copy; one effect passes whichever side
	// changed on to the other (a changed Date, compared by time, not by identity).
	let inner = $state<Date | null>(value);
	let seenOuter: Date | null = value;
	let seenInner: Date | null = value;
	const same = (a: Date | null, b: Date | null) =>
		(a?.getTime() ?? null) === (b?.getTime() ?? null);

	$effect(() => {
		const outer = value;
		const own = inner;
		if (!same(outer, seenOuter)) {
			seenOuter = seenInner = outer;
			inner = outer;
		} else if (!same(own, seenInner)) {
			seenOuter = seenInner = own;
			value = own;
		}
	});

	const hidden = $derived(dateOnly ? localDayText(value) : isoText(value));
</script>

<div class="km-date" class:is-disabled={disabled}>
	<DateInput
		bind:value={inner}
		timePrecision={dateOnly ? null : 'minute'}
		format={dateOnly ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm'}
		placeholder={placeholder ?? (dateOnly ? 'yyyy-mm-dd' : 'yyyy-mm-dd hh:mm')}
		{id}
		{disabled}
		{required}
		{min}
		{max}
		{dynamicPositioning}
		{closeOnSelection}
	/>
	{#if name}<input type="hidden" {name} value={hidden} />{/if}
</div>

<style>
	/* Date inputs dark background */
	.km-date :global(.date-picker-svelte-input) {
		background-color: #1f2937; /* gray-800 */
		color: #f9fafb; /* gray-100 */
		border-color: #374151; /* gray-700 */
	}

	/* The library paints a disabled field light; here it goes dark and muted. */
	.km-date.is-disabled {
		--date-picker-background: var(--km-selected);
		--date-picker-foreground: #9ca3af;
	}

	@media (max-width: 1023px) {
		.km-date :global(.date-picker-calendar-container) {
			right: 0 !important;
			left: auto !important;
			transform: translateX(0) !important;
		}

		.km-date :global(.picker) {
			right: 0 !important;
			left: auto !important;
			transform: translateX(0) !important;
		}
	}

	.km-date :global(.date-picker-calendar-container) {
		z-index: 1000 !important;
		position: fixed !important;
		width: auto !important;
		max-width: none !important;
	}

	.km-date :global(.picker) {
		position: fixed !important;
		z-index: 1001 !important;
		max-width: none !important;
		width: auto !important;
	}

	.km-date :global(.date-time-picker) {
		position: relative !important;
		z-index: 1002 !important;
	}
</style>
