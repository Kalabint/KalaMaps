<script lang="ts" module>
	/**
	 * Where "All" starts, in every range picker: one start, so the same range is
	 * the same request and the same heat cache entry wherever it was picked.
	 */
	export const ALL_FROM = new Date(2010, 0, 1);
</script>

<script lang="ts">
	import KmDateInput from '$lib/components/KmDateInput.svelte';
	import { dateText } from '$lib/utils/dateLabels';
	import {
		subDays,
		subHours,
		subMinutes,
		subWeeks,
		subMonths,
		subYears,
		addDays,
		addHours,
		addMinutes,
		addWeeks,
		addMonths,
		addYears,
		isValid,
		isLastDayOfMonth,
		startOfToday,
		endOfToday,
		startOfYesterday,
		endOfYesterday
	} from 'date-fns';

	let {
		t_start = $bindable(),
		t_end = $bindable(),
		// Public API: Sidebar binds onclose; DatePanel has no close control wired yet.
		// eslint-disable-next-line @typescript-eslint/no-unused-vars
		onclose = () => {},
		inline = false
	}: {
		t_start: Date;
		t_end: Date;
		onclose?: () => void;
		/** In a container's flow (a popover, a form) instead of floating: full width, no shadow. */
		inline?: boolean;
	} = $props();

	// Local $state variables — DateInput binds to these, not directly to the
	// $bindable() props. This avoids Svelte 5 runes/legacy interop issues where
	// bind:value on a $bindable() prop may not propagate correctly to the parent.
	let startVal = $state(t_start);
	let endVal = $state(t_end);

	// Push local changes → parent when DateInput edits the value directly.
	// Preset functions bypass this by also writing to t_start/t_end directly
	// ($bindable() direct assignment is synchronous; $effect is not).
	$effect(() => {
		t_start = startVal;
	});
	$effect(() => {
		t_end = endVal;
	});

	/** Synchronously update both local DateInput state and parent $bindable() props. */
	function setDates(newStart: Date, newEnd: Date) {
		presetJustSet = true;
		startVal = newStart;
		t_start = newStart;
		endVal = newEnd;
		t_end = newEnd;
	}

	// --- Presets ---
	// The clicked preset stays marked until the range changes by any OTHER means
	// (manual date edit, shift buttons). presetJustSet lets the date-change effect
	// below tell a preset's own writes apart from those.
	let activePreset: string | null = $state(null);
	let presetJustSet = false;
	$effect(() => {
		void startVal;
		void endVal;
		if (presetJustSet) {
			presetJustSet = false;
			return;
		}
		activePreset = null;
	});

	function setPreset(unit: 'hours' | 'days', amount: number) {
		const now = new Date();
		const start = unit === 'hours' ? subHours(now, amount) : subDays(now, amount);
		setDates(start, now);
		activePreset = `${amount}${unit}`;
	}

	function setToday() {
		setDates(startOfToday(), endOfToday());
		activePreset = 'today';
	}

	function setYesterday() {
		setDates(startOfYesterday(), endOfYesterday());
		activePreset = 'yesterday';
	}

	function setAll() {
		setDates(ALL_FROM, new Date());
		activePreset = 'all';
	}

	// --- Shift / adjust helpers ---
	type AdjustUnit = 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';

	// One table instead of three copies of a 6-unit ternary ladder.
	const UNIT_FNS: Record<
		AdjustUnit,
		{ add: (d: Date, n: number) => Date; sub: (d: Date, n: number) => Date }
	> = {
		minute: { add: addMinutes, sub: subMinutes },
		hour: { add: addHours, sub: subHours },
		day: { add: addDays, sub: subDays },
		week: { add: addWeeks, sub: subWeeks },
		month: { add: addMonths, sub: subMonths },
		year: { add: addYears, sub: subYears }
	};
	const unitFn = (amount: number, unit: AdjustUnit) =>
		amount > 0 ? UNIT_FNS[unit].add : UNIT_FNS[unit].sub;

	function shiftRange(amount: number, unit: AdjustUnit) {
		if (!isValid(startVal) || !isValid(endVal)) return;
		const fn = unitFn(amount, unit);
		const absAmount = Math.abs(amount);
		// Months and years step by the calendar: an end at a month's last day stays one,
		// or the step from a 30 day month would lose the 31st.
		const atMonthEnd = (unit === 'month' || unit === 'year') && isLastDayOfMonth(endVal);
		startVal = fn(startVal, absAmount);
		endVal = atMonthEnd ? endOfMonthAt(fn(endVal, absAmount), endVal) : fn(endVal, absAmount);
	}

	// --- Adjust Start/End Independently ---
	function adjustStartTime(amount: number, unit: AdjustUnit) {
		if (!isValid(startVal)) return;
		let newStart = unitFn(amount, unit)(startVal, Math.abs(amount));
		if (newStart > endVal) newStart = endVal;
		startVal = newStart;
	}

	function adjustEndTime(amount: number, unit: AdjustUnit) {
		if (!isValid(endVal)) return;
		let newEnd = unitFn(amount, unit)(endVal, Math.abs(amount));
		if (newEnd < startVal) newEnd = startVal;
		endVal = newEnd;
	}

	/** The last day of `month`, at the time of day of `clock`. */
	function endOfMonthAt(month: Date, clock: Date): Date {
		const out = new Date(clock);
		out.setFullYear(month.getFullYear(), month.getMonth() + 1, 0);
		return out;
	}

	// ---- New shift UI state ----
	let target: 'range' | 'start' | 'end' = $state('range');
	let direction: -1 | 1 = $state(1);
	let amount: number = $state(1); // 1-48
	let unit: AdjustUnit = $state('hour');

	function applyShift() {
		const signedAmount = amount * direction;
		if (target === 'range') {
			shiftRange(signedAmount, unit);
		} else if (target === 'start') {
			adjustStartTime(signedAmount, unit);
		} else {
			adjustEndTime(signedAmount, unit);
		}
		// Sync to parent immediately (don't rely solely on $effect timing)
		t_start = startVal;
		t_end = endVal;
	}
</script>

<div
	class="side-panel date-panel bg-[color:var(--km-surface)] text-[color:var(--km-text-strong)] border border-[color:var(--km-border-field)] shadow-sm"
	class:inline
>
	<h3
		class="text-lg font-semibold text-[color:var(--km-text-strong)] text-center py-2 border-b border-[color:var(--km-border-field)]"
	>
		Date Selector
	</h3>
	<!-- Presets first: the one-tap ranges are the common case; exact dates below. -->
	<div class="panel-section px-4 py-2">
		<h4 class="text-sm font-semibold text-center text-[color:var(--km-text-strong)] mb-2">
			Presets
		</h4>
		<div class="panel-controls flex flex-wrap gap-2">
			<button
				class="btn-panel"
				class:active={activePreset === 'today'}
				onclick={setToday}
				title="Set range to today (00:00 - 23:59)">Today</button
			>
			<button
				class="btn-panel"
				class:active={activePreset === 'yesterday'}
				onclick={setYesterday}
				title="Set range to yesterday (00:00 - 23:59)">Yesterday</button
			>
			<button
				class="btn-panel"
				class:active={activePreset === '7days'}
				onclick={() => setPreset('days', 7)}
				title="Set range to last 7 days from now">Last 7d</button
			>
			<button
				class="btn-panel"
				class:active={activePreset === '30days'}
				onclick={() => setPreset('days', 30)}
				title="Set range to last month from now">Last month</button
			>
			<button
				class="btn-panel"
				class:active={activePreset === '365days'}
				onclick={() => setPreset('days', 365)}
				title="Set range to last year from now">Last year</button
			>
			<button
				class="btn-panel"
				class:active={activePreset === 'all'}
				onclick={setAll}
				title="Set range to {dateText(ALL_FROM)} → now">All</button
			>
		</div>
	</div>

	<div class="date-inputs border-t border-[color:var(--km-border-field)] px-4 py-2">
		<label class="flex items-center justify-between gap-2">
			Start:
			<KmDateInput bind:value={startVal} width="150px" placeholder="Start date/time" />
		</label>
		<label class="flex items-center justify-between gap-2">
			End:
			<KmDateInput bind:value={endVal} width="150px" placeholder="End date/time" />
		</label>
	</div>

	<!-- New Shift Controls -->
	<div class="panel-section border-t border-[color:var(--km-border-field)] px-4 py-2">
		<h4 class="text-sm font-semibold text-center text-[color:var(--km-text-strong)] mb-3">Shift</h4>
		<!-- Target selection -->
		<div class="flex justify-center gap-2 mb-2">
			{#each ['start', 'range', 'end'] as t (t)}
				<button
					class="btn-panel px-3 py-1"
					class:active={target === t}
					onclick={() => (target = t as 'start' | 'range' | 'end')}
				>
					{t.charAt(0).toUpperCase() + t.slice(1)}
				</button>
			{/each}
		</div>
		<!-- Split unit buttons with visual cues -->
		<div class="flex flex-col items-center gap-4 mb-3 mt-2 w-full">
			<div class="grid grid-cols-3 gap-2 w-full">
				{#each ['Minute', 'Hour', 'Day', 'Week', 'Month', 'Year'] as label (label)}
					<div class="flex flex-col items-center w-full">
						<div class="split-container relative group w-full">
							<button
								class="split-button left"
								onclick={() => {
									unit = label.toLowerCase() as AdjustUnit;
									amount = 1;
									direction = -1;
									applyShift();
								}}
								aria-label={`Shift ${label} backward`}
							>
								←
							</button>
							<button
								class="split-button right"
								onclick={() => {
									unit = label.toLowerCase() as AdjustUnit;
									amount = 1;
									direction = 1;
									applyShift();
								}}
								aria-label={`Shift ${label} forward`}
							>
								→
							</button>
							<span class="split-text">{label}</span>
						</div>
					</div>
				{/each}
			</div>
			<div class="text-xs text-[color:var(--km-text-cool-dim)] text-center">
				Tap left/right side of each unit to shift time
			</div>
		</div>
	</div>
</div>

<style>
	/* Split button styles */
	.split-container {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		min-height: 44px;
		background: var(--km-tint-10);
		border: 1px solid var(--km-tint-22);
		border-radius: 6px;
		overflow: hidden;
		transition: all 0.2s ease;
		padding: 0 2px;
	}

	.split-container:hover {
		background: var(--km-tint-15);
		transform: translateY(-1px);
		box-shadow: 0 2px 8px var(--km-shadow-20);
	}

	.split-container:active {
		transform: translateY(0);
	}
	.split-button {
		background: none;
		border: none;
		padding: 0;
		margin: 0;
		font: inherit;
		color: var(--km-glass-text-70);
		cursor: pointer;
		position: absolute;
		top: 0;
		left: 0;
		width: 100%;
		height: 100%;
		font-weight: 500;
		font-size: 0.9rem;
		transition: all 0.2s ease;
	}

	.split-button.left {
		clip-path: polygon(0 0, 50% 0, 50% 100%, 0 100%);
	}

	.split-button.right {
		clip-path: polygon(50% 0, 100% 0, 100% 100%, 50% 100%);
	}

	.split-button.left:hover {
		background: linear-gradient(90deg, var(--km-accent-20) 0%, transparent 50%);
	}

	.split-button.right:hover {
		background: linear-gradient(90deg, transparent 50%, var(--km-accent-20) 100%);
	}

	.split-text {
		position: relative;
		z-index: 1;
		pointer-events: none;
		padding: 0 12px;
		font-size: 1rem;
		font-weight: 500;
	}
	.split-button:focus {
		outline: none;
	}

	/* Base side-panel styles */
	.side-panel {
		position: absolute;
		border-radius: 4px;
		padding: 0px;
		box-shadow: 0 2px 4px var(--km-shadow-20);
		z-index: 10;
		display: flex;
		flex-direction: column;
		font-size: 14px;
		max-height: calc(100vh - 40px);
		max-height: calc(100dvh - 40px);
		overflow-y: auto;
	}

	/* Date Panel Specific Styles */
	.date-panel {
		top: 10px;
		right: 0;
		width: 300px;
		background: var(--km-surface);
	}
	.date-panel.inline {
		position: static;
		width: 100%;
		max-height: none;
		box-shadow: none;
	}

	.date-inputs {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin-bottom: 10px;
	}
	.date-inputs label {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-size: 13px;
		font-weight: 500;
	}

	/* Section styling */
	.panel-section {
		border-top: 1px solid var(--km-line-light);
		padding-top: 8px;
		margin-bottom: 8px;
	}
	.panel-section h4 {
		margin: 0 0 8px 0;
		font-size: 13px;
		font-weight: 600;
		text-align: center;
		color: var(--km-text-faint-4);
	}

	/* Shared panel controls base style */
	.panel-controls {
		display: flex;
		justify-content: space-around; /* Or space-between */
		gap: 5px; /* Add some gap */
		margin-bottom: 8px; /* Reduced margin */
		/* Allow wrapping */
		flex-wrap: wrap;
	}

	/* Button style matching DevicePanel. Plain CSS: @apply is never processed
	   here (Tailwind runs from the CDN; component styles skip its compiler). */
	.btn-panel {
		padding: 4px 8px;
		font-size: 12px;
		line-height: 16px;
		font-weight: 500;
		color: var(--km-text-strong);
		background-color: transparent;
		border: 1px solid var(--km-border-loud);
		border-radius: 4px;
		cursor: pointer;
	}
	.btn-panel:hover {
		background-color: var(--km-surface-strong);
	}
	.btn-panel.active {
		background-color: var(--km-tint-22);
	}
	.btn-panel:disabled {
		opacity: 0.5;
	}

	.panel-controls button {
		flex: 1 1 auto;
		min-width: 35px;
		white-space: nowrap;
	}
</style>
