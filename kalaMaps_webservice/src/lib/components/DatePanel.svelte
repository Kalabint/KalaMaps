<script lang="ts">
    import { createEventDispatcher } from 'svelte';
    import { DateInput } from 'date-picker-svelte';
    // Note: CSS should be imported globally in a layout file
    import {
        subDays, subHours, addDays, subWeeks, addWeeks, subMonths, addMonths, 
        isValid
    } from 'date-fns';

    export let t_start: Date;
    export let t_end: Date;
    export let showDatePanel: boolean = true;

    const dispatch = createEventDispatcher();

    // Presets
    function setPreset(unit: 'hours' | 'days', amount: number) {
        const now = new Date();
        t_end = now;
        if (unit === 'hours') {
            t_start = subHours(now, amount);
        } else { // days
            t_start = subDays(now, amount);
        }
        // Notify parent if using events instead of binding
        // dispatch('update:range', { start: t_start, end: t_end });
    }

    // Shifting
    function shiftRange(amount: number, unit: 'day' | 'week' | 'month') {
        if (!isValid(t_start) || !isValid(t_end)) return;
        if (unit === 'day') {
            t_start = addDays(t_start, amount);
            t_end = addDays(t_end, amount);
        } else if (unit === 'week') {
            t_start = addWeeks(t_start, amount);
            t_end = addWeeks(t_end, amount);
        } else { // month
            t_start = addMonths(t_start, amount);
            t_end = addMonths(t_end, amount);
        }
        // dispatch('update:range', { start: t_start, end: t_end });
    }

     function closePanel() {
        showDatePanel = false;
        // dispatch('update:showDatePanel', false);
    }
</script>

{#if showDatePanel}
<div class="side-panel date-panel">
    <button class="close-button" on:click={closePanel} title="Close Dates">×</button>
    <h3>Date Range</h3>
    <div class="date-inputs">
        <label> Start:
            <DateInput 
                bind:value={t_start} 
                timePrecision="minute" 
                format="yyyy-MM-dd HH:mm"
                placeholder="Start date/time"
            />
        </label>
        <label> End:
            <DateInput 
                bind:value={t_end} 
                timePrecision="minute" 
                format="yyyy-MM-dd HH:mm"
                placeholder="End date/time"
            />
        </label>
    </div>
    <div class="panel-controls date-presets">
        <button on:click={() => setPreset('hours', 24)}>24h</button>
        <button on:click={() => setPreset('days', 3)}>3d</button>
        <button on:click={() => setPreset('days', 7)}>7d</button>
    </div>
    <div class="panel-controls date-shifts">
        <button on:click={() => shiftRange(-1, 'day')} title="Shift Back 1 Day">&#x2190; D</button>
        <button on:click={() => shiftRange(1, 'day')} title="Shift Forward 1 Day">D &#x2192;</button>
        <button on:click={() => shiftRange(-1, 'week')} title="Shift Back 1 Week">&#x2190; W</button>
        <button on:click={() => shiftRange(1, 'week')} title="Shift Forward 1 Week">W &#x2192;</button>
        <button on:click={() => shiftRange(-1, 'month')} title="Shift Back 1 Month">&#x2190; M</button>
        <button on:click={() => shiftRange(1, 'month')} title="Shift Forward 1 Month">M &#x2192;</button>
    </div>
</div>
{/if}

<style>
    /* Styles specific to the date panel */
    .date-panel {
        /* Positioning will be handled by parent or global styles */
        width: 260px;
        background: white;
    }

    .date-inputs {
        display: flex;
        flex-direction: column;
        gap: 10px;
        margin-bottom: 15px;
    }
    .date-inputs label {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 13px;
        font-weight: 500;
    }

    .date-presets,
    .date-shifts {
        margin-bottom: 12px;
        padding-top: 8px;
        border-top: 1px solid #eee;
    }

    .panel-controls {
        display: flex;
        justify-content: space-around;
        gap: 5px;
    }

     .panel-controls button {
         padding: 5px 8px;
         font-size: 12px;
         flex-grow: 1; 
         border: 1px solid #ccc;
         background-color: #f0f0f0;
         border-radius: 3px;
         cursor: pointer;
         text-align: center;
         min-width: 40px;
     }
     .panel-controls button:hover {
         background-color: #e0e0e0;
         border-color: #bbb;
     }

    .date-shifts button {
         flex-grow: 0;
    }

     /* Base side panel styles (duplicated) */
     .side-panel {
        position: absolute;
        border-radius: 4px;
        padding: 10px;
        box-shadow: 0 2px 4px rgba(0,0,0,0.2);
        z-index: 10;
        display: flex;
        flex-direction: column;
        font-size: 14px;
        max-height: calc(100vh - 20px);
        top: 10px;
        left: 240px; /* Position relative to device panel */
    }

    .side-panel h3 {
        margin-top: 0;
        margin-bottom: 10px;
        font-size: 16px;
        text-align: center;
        border-bottom: 1px solid #ccc;
        padding-bottom: 5px;
    }

    .close-button {
        position: absolute;
        top: 5px;
        right: 5px;
        background: none;
        border: none;
        font-size: 18px;
        font-weight: bold;
        color: #666;
        cursor: pointer;
        padding: 0 5px;
        line-height: 1;
    }
    .close-button:hover {
        color: #000;
    }

    /* Global date input styles (consider moving to global CSS) */
     :global(.date-picker-svelte-input) {
        padding: 5px 8px;
        border: 1px solid #ccc;
        border-radius: 3px;
        font-size: 13px;
        width: 165px;
        text-align: center;
    }

    :global(.date-picker-svelte-input:disabled) {
        background-color: #eee;
    }

</style> 