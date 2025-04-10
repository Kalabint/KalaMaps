<script lang="ts">
    import { createEventDispatcher } from 'svelte';

    export let allDeviceIdsList: number[] = [];
    export let visibleDeviceIdsArray: number[] = []; // Use bind:visibleDeviceIdsArray in parent
    export let showDevicePanel: boolean = true; // Use bind:showDevicePanel in parent

    const dispatch = createEventDispatcher();

    function selectAllDevices() {
        visibleDeviceIdsArray = [...allDeviceIdsList];
        // Dispatch event to notify parent if needed, though binding handles state
        // dispatch('update:visibleDeviceIdsArray', visibleDeviceIdsArray);
    }

    function deselectAllDevices() {
        visibleDeviceIdsArray = [];
        // dispatch('update:visibleDeviceIdsArray', visibleDeviceIdsArray);
    }

    function closePanel() {
        showDevicePanel = false;
        // dispatch('update:showDevicePanel', false);
    }
</script>

{#if showDevicePanel}
<div class="side-panel device-panel">
    <button class="close-button" on:click={closePanel} title="Close Devices">×</button>
    <h3>Devices</h3>
    {#if allDeviceIdsList.length > 0}
        <div class="panel-controls device-controls">
            <button on:click={selectAllDevices}>All</button>
            <button on:click={deselectAllDevices}>None</button>
        </div>
        <div class="panel-list device-list">
            {#each allDeviceIdsList as deviceId (deviceId)}
                <label>
                    <input type="checkbox" bind:group={visibleDeviceIdsArray} value={deviceId}/>
                    Device {deviceId}
                </label>
            {/each}
        </div>
        <p>Visible: {visibleDeviceIdsArray.length} / {allDeviceIdsList.length}</p>
    {:else}
        <p>No devices available.</p> 
    {/if}
</div>
{/if}

<style>
    /* Styles specific to the device panel */
    .device-panel {
        /* Positioning (e.g., top, left) will be handled by parent or general .side-panel styles */
        width: 200px;
        background: white; 
    }

    .panel-controls {
        display: flex;
        justify-content: space-around;
        margin-bottom: 10px;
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

    .panel-list {
        overflow-y: auto;
        flex-grow: 1;
        border: 1px solid #ccc;
        padding: 5px;
        background: #fff;
        margin-bottom: 5px;
    }

    .device-list label {
        display: block;
        margin-bottom: 4px;
        cursor: pointer;
        user-select: none;
    }
    .device-list label input {
        margin-right: 5px;
        vertical-align: middle;
    }

     .device-panel p {
        margin: 5px 0 0 0;
        font-size: 12px;
        text-align: center;
     }

    /* Base side panel styles (duplicated from parent for now, could be global) */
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
        left: 10px;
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

</style> 