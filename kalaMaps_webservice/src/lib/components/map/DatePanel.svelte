<script lang="ts">
    import { createEventDispatcher } from 'svelte';
    import { DateInput } from 'date-picker-svelte';
    // @ts-ignore - Silencing error as @types/date-fns was not installed
    import {
        subDays, subHours, subMinutes, subWeeks, subMonths, subYears,
        addDays, addHours, addMinutes, addWeeks, addMonths, addYears,
        isValid,
        startOfToday, endOfToday, startOfYesterday, endOfYesterday
    } from 'date-fns';

    export let t_start: Date;
    export let t_end: Date;

    const dispatch = createEventDispatcher();

    function closePanel() {
        dispatch('close');
    }

    // --- Presets ---
    function setPreset(unit: 'hours' | 'days', amount: number) {
        const now = new Date();
        t_end = now;
        if (unit === 'hours') {
            t_start = subHours(now, amount);
        } else { // days
            t_start = subDays(now, amount);
        }
    }

    function setToday() {
        t_start = startOfToday();
        t_end = endOfToday();
    }

    function setYesterday() {
        t_start = startOfYesterday();
        t_end = endOfYesterday();
    }

    // All-time preset
    function setAll() {
        t_start = new Date(2010, 0, 1);
        t_end = new Date();
    }

    // --- Shift Entire Range ---
    function shiftRange(amount: number, unit: 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year') {
        if (!isValid(t_start) || !isValid(t_end)) return;
        const addFn = amount > 0 ?
            (unit === 'minute' ? addMinutes : unit === 'hour' ? addHours : unit === 'day' ? addDays : unit === 'week' ? addWeeks : unit === 'month' ? addMonths : addYears) :
            (unit === 'minute' ? subMinutes : unit === 'hour' ? subHours : unit === 'day' ? subDays : unit === 'week' ? subWeeks : unit === 'month' ? subMonths : subYears);
        const absAmount = Math.abs(amount);
        // Need to reassign for reactivity
        t_start = addFn(t_start, absAmount); 
        t_end = addFn(t_end, absAmount);
    }

    // --- Adjust Start/End Independently ---
    type AdjustUnit = 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';

    function adjustStartTime(amount: number, unit: AdjustUnit) {
        if (!isValid(t_start)) return;
        const addFn = amount > 0 ?
            (unit === 'minute' ? addMinutes : unit === 'hour' ? addHours : unit === 'day' ? addDays : unit === 'week' ? addWeeks : unit === 'month' ? addMonths : addYears) :
            (unit === 'minute' ? subMinutes : unit === 'hour' ? subHours : unit === 'day' ? subDays : unit === 'week' ? subWeeks : unit === 'month' ? subMonths : subYears);
        let new_t_start = addFn(t_start, Math.abs(amount));
        // Ensure start doesn't go past end
        if (new_t_start > t_end) {
            new_t_start = t_end;
        }
        t_start = new_t_start; // Reassign for reactivity
    }

     function adjustEndTime(amount: number, unit: AdjustUnit) {
        if (!isValid(t_end)) return;
         const addFn = amount > 0 ?
             (unit === 'minute' ? addMinutes : unit === 'hour' ? addHours : unit === 'day' ? addDays : unit === 'week' ? addWeeks : unit === 'month' ? addMonths : addYears) :
             (unit === 'minute' ? subMinutes : unit === 'hour' ? subHours : unit === 'day' ? subDays : unit === 'week' ? subWeeks : unit === 'month' ? subMonths : subYears);
        let new_t_end = addFn(t_end, Math.abs(amount));
        // Ensure end doesn't go before start
         if (new_t_end < t_start) {
             new_t_end = t_start;
         }
         t_end = new_t_end; // Reassign for reactivity
    }

</script>

<div class="side-panel date-panel">
    <button class="close-button" on:click={closePanel} title="Close Dates">×</button>
    <h3>Date Range</h3>
    <div class="date-inputs">
       <label> Start:
           <DateInput bind:value={t_start} timePrecision="minute" format="yyyy-MM-dd HH:mm" placeholder="Start date/time" dynamicPositioning={false} />
       </label>
        <label> End:
           <DateInput bind:value={t_end} timePrecision="minute" format="yyyy-MM-dd HH:mm" placeholder="End date/time" dynamicPositioning={false} />
       </label>
    </div>

    <!-- Presets -->
    <div class="panel-section">
        <h4>Presets</h4>
        <div class="panel-controls">
            <button on:click={setToday} title="Set range to today (00:00 - 23:59)">Today</button>
            <button on:click={setYesterday} title="Set range to yesterday (00:00 - 23:59)">Yesterday</button>
            <button on:click={() => setPreset('hours', 24)} title="Set range to last 24 hours from now">Last 24h</button>
            <button on:click={() => setPreset('days', 7)} title="Set range to last 7 days from now">Last 7d</button>
            <button on:click={setAll} title="Set range to 2010-01-01 → now">All</button>
        </div>
    </div>

    <!-- Shift Range -->
    <div class="panel-section">
        <h4>Shift Range</h4>
        <div class="panel-controls">
            <button on:click={() => shiftRange(-1, 'day')} title="Shift range back 1 day">&larr; D</button>
            <button on:click={() => shiftRange(1, 'day')} title="Shift range forward 1 day">D &rarr;</button>
            <button on:click={() => shiftRange(-1, 'week')} title="Shift range back 1 week">&larr; W</button>
            <button on:click={() => shiftRange(1, 'week')} title="Shift range forward 1 week">W &rarr;</button>
             <button on:click={() => shiftRange(-1, 'month')} title="Shift range back 1 month">&larr; M</button>
            <button on:click={() => shiftRange(1, 'month')} title="Shift range forward 1 month">M &rarr;</button>
        </div>
         <div class="panel-controls">
             <button on:click={() => shiftRange(-1, 'hour')} title="Shift range back 1 hour">&larr; h</button>
            <button on:click={() => shiftRange(1, 'hour')} title="Shift range forward 1 hour">h &rarr;</button>
            <button on:click={() => shiftRange(-6, 'hour')} title="Shift range back 6 hours">&larr; 6h</button>
            <button on:click={() => shiftRange(6, 'hour')} title="Shift range forward 6 hours">6h &rarr;</button>
             <button on:click={() => shiftRange(-1, 'year')} title="Shift range back 1 year">&larr; Y</button>
            <button on:click={() => shiftRange(1, 'year')} title="Shift range forward 1 year">Y &rarr;</button>
        </div>
    </div>

    <!-- Adjust Start -->
    <div class="panel-section">
        <h4>Adjust Start Time</h4>
        <div class="panel-controls">
            <button on:click={() => adjustStartTime(-1, 'day')} title="Move start time 1 day earlier (longer range)">&larr; D</button>
            <button on:click={() => adjustStartTime(1, 'day')} title="Move start time 1 day later (shorter range)">D &rarr;</button>
            <button on:click={() => adjustStartTime(-1, 'week')} title="Move start time 1 week earlier (longer range)">&larr; W</button>
            <button on:click={() => adjustStartTime(1, 'week')} title="Move start time 1 week later (shorter range)">W &rarr;</button>
        </div>
        <div class="panel-controls">
            <button on:click={() => adjustStartTime(-1, 'hour')} title="Move start 1 hour earlier">&larr; 1h</button>
            <button on:click={() => adjustStartTime(1, 'hour')} title="Move start 1 hour later">1h &rarr;</button>
            <button on:click={() => adjustStartTime(-6, 'hour')} title="Move start 6 hours earlier">&larr; 6h</button>
            <button on:click={() => adjustStartTime(6, 'hour')} title="Move start 6 hours later">6h &rarr;</button>
            <button on:click={() => adjustStartTime(-1, 'year')} title="Move start 1 year earlier">&larr; 1Y</button>
            <button on:click={() => adjustStartTime(1, 'year')} title="Move start 1 year later">1Y &rarr;</button>
        </div>
    </div>

    <!-- Adjust End -->
     <div class="panel-section">
        <h4>Adjust End Time</h4>
        <div class="panel-controls">
            <button on:click={() => adjustEndTime(-1, 'day')} title="Move end time 1 day earlier (shorter range)">&larr; D</button>
            <button on:click={() => adjustEndTime(1, 'day')} title="Move end time 1 day later (longer range)">D &rarr;</button>
            <button on:click={() => adjustEndTime(-1, 'week')} title="Move end time 1 week earlier (shorter range)">&larr; W</button>
            <button on:click={() => adjustEndTime(1, 'week')} title="Move end time 1 week later (longer range)">W &rarr;</button>
        </div>
        <div class="panel-controls">
            <button on:click={() => adjustEndTime(-1, 'hour')} title="Move end 1 hour earlier">&larr; 1h</button>
            <button on:click={() => adjustEndTime(1, 'hour')} title="Move end 1 hour later">1h &rarr;</button>
            <button on:click={() => adjustEndTime(-6, 'hour')} title="Move end 6 hours earlier">&larr; 6h</button>
            <button on:click={() => adjustEndTime(6, 'hour')} title="Move end 6 hours later">6h &rarr;</button>
            <button on:click={() => adjustEndTime(-1, 'year')} title="Move end 1 year earlier">&larr; 1Y</button>
            <button on:click={() => adjustEndTime(1, 'year')} title="Move end 1 year later">1Y &rarr;</button>
        </div>
    </div>

</div>

<style>
    /* Base side-panel styles (can be inherited or defined here/globally) */
    .side-panel {
        position: absolute;
        border-radius: 4px;
        padding: 0px;
        box-shadow: 0 2px 4px rgba(0,0,0,0.2);
        z-index: 10;
        display: flex;
        flex-direction: column;
        font-size: 14px;
        max-height: calc(100vh - 40px); /* Adjusted max-height */
        overflow-y: auto; /* Add scroll if content overflows */
    }

    /* Date Panel Specific Styles */
    .date-panel {
        top: 10px;
        right: 0px; /* Back to edge for now */
        width: 300px; /* Wider to accommodate controls */
        background: white;
    }

    .close-button {
        position: absolute;
        top: 5px;
        right: 5px;
        background: none;
        border: none;
        font-size: 18px;
        cursor: pointer;
        padding: 0;
        line-height: 1;
    }

     .date-inputs {
        display: flex;
        flex-direction: column;
        gap: 10px;
        margin-bottom: 10px; /* Reduced margin */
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
        border-top: 1px solid #eee;
        padding-top: 8px;
        margin-bottom: 8px;
    }
    .panel-section h4 {
        margin: 0 0 8px 0;
        font-size: 13px;
        font-weight: 600;
        text-align: center;
        color: #555;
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

    /* Shared button style within panel controls */
    .panel-controls button {
         padding: 4px 6px; /* Slightly smaller padding */
         font-size: 11px; /* Smaller font */
         flex-grow: 1; /* Allow buttons to grow */
         min-width: 35px; /* Adjust min-width */
         border: 1px solid #ccc;
         background-color: #f0f0f0;
         border-radius: 3px;
         cursor: pointer;
         text-align: center;
     }

    /* Global styles needed by DateInput */
    :global(.date-picker-svelte-input) {
        padding: 5px 8px;
        border: 1px solid #ccc;
        border-radius: 3px;
        font-size: 13px;
        width: 100%; /* Fill available width */
        flex: 1 1 auto;
        text-align: center;
        box-sizing: border-box;
    }

    :global(.date-picker-svelte-input:disabled) {
        background-color: #eee;
    }

    :global(.date-picker-calendar-container) {
        z-index: 100;
        /* Position relative to input - adjust if needed */
        /* left: 0 !important; */
        /* top: 100% !important; */
        /* right: auto !important; */
        /* transform: translateY(2px); */
    }

</style> 