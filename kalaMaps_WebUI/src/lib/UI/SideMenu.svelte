<script>
  import { slide } from 'svelte/transition';
  import { isOpen } from '../store.js'; // Adjust the path as necessary
  import Button from '@smui/button';
  import Slider from '@smui/slider';
  import TextField from '@smui/textfield';
  import MapSettings from './MapSettings.svelte'; // Adjust the path as necessary
  import { get, writable } from 'svelte/store';
  import { kalaMapLayerSettings } from '../DeckGL/kalaMapsConfig.js';

  const kmlayerConfig = get(kalaMapLayerSettings);

  let timeRangeInput = kmlayerConfig.GEOSERVER.KalaMapsHistory.WMS.TimeRange; // Temporary variable to hold input value

// Function to update the store
function updateTimeRange() {
  kalaMapLayerSettings.update(currentSettings => {
    let newSettings = { ...currentSettings };
    newSettings.GEOSERVER.KalaMapsHistory.WMS.TimeRange = timeRangeInput;
    return newSettings;
  });
}

</script>

<div class="side-menu" in:slide={{duration: 300}} out:slide={{duration: 300}} class:visible={$isOpen}>
  <p>KalaMaps Settings Panel</p>
  

  <p>Date Range</p>
  <TextField bind:value={timeRangeInput} label="Edit Date Range" />
  <Button on:click={updateTimeRange}>Save Changes</Button>

  <p>Date Range: {$kalaMapLayerSettings.GEOSERVER.KalaMaps_LiveData.WMS.TimeRange}</p>
  

  <!-- SMUI Buttons -->
  <Button on:click={() => alert('Button 1 clicked')}>Button 1</Button>
  <Button on:click={() => alert('Button 2 clicked')}>Button 2</Button>
  
  <button on:click={() => isOpen.set(false)}>Close</button>
</div>

<style>
  .side-menu {
    width: 33.33vw; /* One third of the viewport width */
    position: fixed;
    left: 0px;
    top: 70px;
    bottom: 60px;
    transform: translateX(-100%);
    transition: transform 0.3s ease;
    z-index: 100;
    background-color: white; /* Ensure visibility */
    padding: 1rem; /* Add some padding */
    box-sizing: border-box; /* Include padding and border in the element's width */
    display: flex;
    flex-direction: column;
    gap: 1rem; /* Add space between elements */
  }
  .visible {
    transform: translateX(0%);
  }
</style>
