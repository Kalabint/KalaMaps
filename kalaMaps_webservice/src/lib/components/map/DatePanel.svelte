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

    // ---- New shift UI state ----
    let target: 'range' | 'start' | 'end' = 'range';
    let direction: -1 | 1 = 1;
    let amount: number = 1; // 1-48
    let unit: 'hour' | 'day' | 'week' | 'month' | 'year' = 'hour';

    function applyShift() {
        const signedAmount = amount * direction;
        if (target === 'range') {
            shiftRange(signedAmount, unit);
        } else if (target === 'start') {
            adjustStartTime(signedAmount, unit as any);
        } else {
            adjustEndTime(signedAmount, unit as any);
        }
    }

</script>



<div class="side-panel date-panel bg-[#2a2a2a] text-white border border-neutral-600 shadow-sm">
    <h3 class="text-lg font-semibold text-white text-center py-2 border-b border-neutral-600">Date Selector</h3>
    <div class="date-inputs px-4 py-2">
       <label class="flex items-center justify-between gap-2"> Start:
           <DateInput bind:value={t_start} timePrecision="minute" format="yyyy-MM-dd HH:mm" placeholder="Start date/time" dynamicPositioning={true} position="right" />
       </label>
        <label class="flex items-center justify-between gap-2"> End:
           <DateInput bind:value={t_end} timePrecision="minute" format="yyyy-MM-dd HH:mm" placeholder="End date/time" dynamicPositioning={true} position="right" />
       </label>
    </div>

    <!-- Presets -->
    <div class="panel-section border-t border-neutral-600 px-4 py-2">
        <h4 class="text-sm font-semibold text-center text-white mb-2">Presets</h4>
        <div class="panel-controls flex flex-wrap gap-2">
            <button class="btn-panel" on:click={setToday} title="Set range to today (00:00 - 23:59)">Today</button>
            <button class="btn-panel" on:click={setYesterday} title="Set range to yesterday (00:00 - 23:59)">Yesterday</button>
            <button class="btn-panel" on:click={() => setPreset('days', 7)} title="Set range to last 7 days from now">Last 7d</button>
            <button class="btn-panel" on:click={() => setPreset('days', 30)} title="Set range to last month from now">Last month</button>
            <button class="btn-panel" on:click={setAll} title="Set range to 2010-01-01 → now">All</button>
        </div>
    </div>

    <!-- New Shift Controls -->
    <div class="panel-section border-t border-neutral-600 px-4 py-2">
        <h4 class="text-sm font-semibold text-center text-white mb-3">Shift</h4>
        <!-- Target selection -->
        <div class="flex justify-center gap-2 mb-2">
            {#each ['start','range','end'] as t}
                <button class="btn-panel px-3 py-1 {target===t ? 'bg-white/20' : ''}" on:click={() => target = t as any}>
                    {t.charAt(0).toUpperCase() + t.slice(1)}
                </button>
            {/each}
        </div>
        <!-- Split unit buttons with visual cues -->
        <div class="flex flex-col items-center gap-4 mb-3 mt-2 w-full">
            <div class="grid grid-cols-3 gap-2 w-full">
                {#each ['Minute', 'Hour', 'Day', 'Week', 'Month', 'Year'] as label}
                    <div class="flex flex-col items-center w-full">
                        <div class="split-container relative group w-full">
                            <button 
                                class="split-button left" 
                                on:click={() => { unit = label.toLowerCase() as any; amount = 1; direction = -1; applyShift(); }}
                                aria-label={`Shift ${label} backward`}
                            >
                                ←
                            </button>
                            <button 
                                class="split-button right" 
                                on:click={() => { unit = label.toLowerCase() as any; amount = 1; direction = 1; applyShift(); }}
                                aria-label={`Shift ${label} forward`}
                            >
                                →
                            </button>
                            <span class="split-text">{label}</span>
                        </div>
                    </div>
                {/each}
            </div>
            <div class="text-xs text-gray-400 text-center">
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
        background: rgba(255, 255, 255, 0.08);
        border: 1px solid rgba(255, 255, 255, 0.2);
        border-radius: 6px;
        overflow: hidden;
        transition: all 0.2s ease;
        padding: 0 2px;
    }
    
    .split-container:hover {
        background: rgba(255, 255, 255, 0.15);
        transform: translateY(-1px);
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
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
        color: rgba(255, 255, 255, 0.7);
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
        background: linear-gradient(90deg, rgba(59, 130, 246, 0.2) 0%, transparent 50%);
    }
    
    .split-button.right:hover {
        background: linear-gradient(90deg, transparent 50%, rgba(59, 130, 246, 0.2) 100%);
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
        box-shadow: 0 2px 4px rgba(0,0,0,0.2);
        z-index: 10;
        display: flex;
        flex-direction: column;
        font-size: 14px;
        max-height: calc(100vh - 40px);
        overflow-y: auto;
    }

    /* Date Panel Specific Styles */
    .date-panel {
        top: 10px;
        right: 0;
        width: 300px;
        background: #2a2a2a;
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

    /* Button style matching DevicePanel */
    .btn-panel {
        @apply px-2 py-1 text-xs font-medium text-white bg-transparent border border-neutral-500 hover:bg-neutral-700 rounded disabled:opacity-50;
    }

    .panel-controls button {
        @apply btn-panel flex-1 min-w-[35px];
    }

    /* Date inputs dark background */
    :global(.date-picker-svelte-input) {
        background-color: #1f2937; /* gray-800 */
        color: #f9fafb;            /* gray-100 */
        border-color: #374151;     /* gray-700 */
    }

    :global(.date-picker-svelte-input:disabled) {
        background-color: #eee;
    }

    @media (max-width: 1023px) {
        :global(.date-picker-calendar-container) {
            right: 0 !important;
            left: auto !important;
            transform: translateX(0) !important;
        }
        
        :global(.picker) {
            right: 0 !important;
            left: auto !important;
            transform: translateX(0) !important;
        }
    }
    
    :global(.date-picker-calendar-container) {
        z-index: 1000 !important;
        position: fixed !important;
        width: auto !important;
        max-width: none !important;
    }
    
    :global(.picker) {
        position: fixed !important;
        z-index: 1001 !important;
        max-width: none !important;
        width: auto !important;
    }
    
    :global(.date-time-picker) {
        position: relative !important;
        z-index: 1002 !important;
    }

</style> 