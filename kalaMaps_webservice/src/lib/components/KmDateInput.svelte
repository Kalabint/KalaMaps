<script lang="ts" module>
	/**
	 * The default earliest date. The library's own default is (current year - 20),
	 * which creeps forward a year at a time.
	 */
	export const DATE_FLOOR = new Date(1980, 0, 1);
</script>

<script lang="ts">
	import { DateInput } from 'date-picker-svelte';
	import { localDayText, isoText, placePicker } from '$lib/utils/dateField';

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
		width = '100%',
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
		/** Width of the text field: a CSS length. Fills its container by default. */
		width?: string;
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

	// The calendar is position: fixed, so it escapes scrolling panels and table wrappers.
	// DateInput's own dynamicPositioning assumes an absolute popup and misplaces a fixed
	// one, so it is off and the popup is placed here whenever it is open.
	let root: HTMLElement | undefined = $state();

	function place() {
		const picker = root?.querySelector<HTMLElement>('.picker');
		const field = root?.querySelector<HTMLElement>('input:not([type="hidden"])');
		if (!root || !picker || !field) return;
		const r = field.getBoundingClientRect();
		const { top, left } = placePicker(
			{ top: r.top, bottom: r.bottom, left: r.left },
			{ width: picker.offsetWidth, height: picker.offsetHeight },
			{ width: window.innerWidth, height: window.innerHeight }
		);
		root.style.setProperty('--km-pick-top', `${top}px`);
		root.style.setProperty('--km-pick-left', `${left}px`);
	}

	$effect(() => {
		if (!root) return;
		let tracking = false;
		const sync = () => {
			const open = !!root!.querySelector('.picker');
			if (open) place();
			if (open === tracking) return;
			tracking = open;
			const act = open ? 'addEventListener' : 'removeEventListener';
			window[act]('scroll', place, true);
			window[act]('resize', place);
		};
		const mo = new MutationObserver(sync);
		mo.observe(root, { childList: true, subtree: true });
		return () => {
			mo.disconnect();
			window.removeEventListener('scroll', place, true);
			window.removeEventListener('resize', place);
		};
	});

	const hidden = $derived(dateOnly ? localDayText(value) : isoText(value));
</script>

<div class="km-date" class:is-disabled={disabled} bind:this={root} style:--date-input-width={width}>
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
		dynamicPositioning={false}
		{closeOnSelection}
	/>
	{#if name}<input type="hidden" {name} value={hidden} />{/if}
</div>

<style>
	/* Date inputs dark background */
	.km-date :global(.date-picker-svelte-input) {
		background-color: var(--km-surface-blue); /* gray-800 */
		color: var(--km-text-strong); /* gray-100 */
		border-color: var(--km-divider); /* gray-700 */
	}

	/* The library paints a disabled field light; here it goes dark and muted. */
	.km-date.is-disabled {
		--date-picker-background: var(--km-selected);
		--date-picker-foreground: var(--km-text-cool-dim);
	}

	.km-date :global(.date-picker-calendar-container) {
		z-index: 1000 !important;
		position: fixed !important;
		width: auto !important;
		max-width: none !important;
	}

	/* Placed by the script above (--km-pick-*), in viewport coordinates. */
	.km-date :global(.picker) {
		position: fixed !important;
		top: var(--km-pick-top, auto) !important;
		left: var(--km-pick-left, auto) !important;
		bottom: auto !important;
		z-index: 1001 !important;
		max-width: none !important;
		width: auto !important;
	}

	.km-date :global(.date-time-picker) {
		position: relative !important;
		z-index: 1002 !important;
	}
</style>
