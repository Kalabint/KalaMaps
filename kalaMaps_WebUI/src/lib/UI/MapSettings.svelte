<script>
    import { writable } from 'svelte/store';
  
    // Assuming you're using these stores to reactively update the map layers
    export const kalaMapsTimeRange = writable('P6000D/PRESENT'); // default time range
    export const deviceIDs = writable('1,12,14,28,30,31,32,33,34,35,36,38'); // default device IDs
  
    // Function to update the map based on new inputs (placeholder for your logic)
    function updateMap() {
      console.log(`Updating map with Time Range: ${$kalaMapsTimeRange} and Device IDs: ${$deviceIDs}`);
      // Insert logic to update the map layers based on new inputs
    }
  </script>
  
  <div class="side-menu">
    <input type="text" bind:value={$kalaMapsTimeRange} placeholder="Time Range (e.g., P6000D/PRESENT)" />
    <input type="text" bind:value={$deviceIDs} placeholder="Device IDs (comma-separated)" />
    <button on:click={updateMap}>Update Map</button>
  </div>
  
  <style>
    .side-menu {
      position: absolute;
      left: 0;
      top: 0;
      padding: 20px;
      background: white;
      z-index: 1;
    }
    input, button {
      display: block;
      margin-bottom: 10px;
    }
  </style>
  