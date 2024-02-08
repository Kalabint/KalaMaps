<script>
  import { onMount } from "svelte";
  import DeckGLMap from './lib/DeckGL/DeckGLMap.svelte';
  import SettingsOverlay from './lib/UI/SideMenu.svelte';
  import IconButton from '@smui/icon-button';
  import { isOpen } from './lib/store.js'; // Import the isOpen store

  // Function to toggle the overlay visibility
  function toggleOverlay() {
    isOpen.update(value => !value); // Correctly toggles the overlay
    console.log('toggleOverlay activated');
  }
</script>

<!-- Updated: Use Svelte event handler syntax -->
<div class="App">
  <div id="deck-gl-container" class="deckGLContainer">
    <DeckGLMap />
    <!-- <canvas id="deckgl-overlay" style="z-index:1;"></canvas> -->
    <button class="kalaMapsSettingsButton material-icons" style="z-index:2; position:absolute; top:20px; right:20px;" on:click={toggleOverlay}>build</button>
    <SettingsOverlay />
  </div>
</div>


<style>

html, body {
  margin: 0;
  padding: 0;
  height: 100%;
  width: 100%;
  overflow: hidden;
}

#deck-gl-container {
  height: 100vh; /* Full viewport height */
  width: 100vw; /* Full viewport width */
  position: relative; /* Necessary for absolute positioning context */
}

#deckgl-overlay {
  width: 100vw; /* Full container width */
  height: 100vh; /* Full container height */
  position: absolute;
  z-index: 1; /* Lower z-index to ensure it stays behind buttons/controls */
}

.kalaMapsSettingsButton {
  position: absolute;
  top: 57px;
  left: 10px;
  color: white;
  background: rgba(0,0,0,0.5);
  padding: 5px;
  border-radius: 5px;
  z-index: 101;
}



</style>

