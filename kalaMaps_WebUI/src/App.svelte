<script>
  import { isOpen, isAuthenticated } from './lib/store.js';
  import LoginForm from "./lib/UI/LoginForm.svelte";
  import DeckGLMap from './lib/DeckGL/DeckGLMap.svelte';
  import SettingsOverlay from './lib/UI/SideMenu.svelte';
  import LoadingScreen from './lib/UI/LoadingScreen.svelte';
  import { writable } from 'svelte/store';
  // import StatusMessage from '.lib/UI/StatusMessage.svelte'
  import { latestDevicePosition } from './lib/script/deviceFollower.js';

   // Example reactive statement to handle latestDevicePosition updates
 $: if ($latestDevicePosition) {
    console.log("Latest position:", $latestDevicePosition);
    // Additional logic to handle the latest device position
  }


  let showLoadingScreen = writable(false); // Set to true upon authentication

  isAuthenticated.subscribe($isAuthenticated => {
    if ($isAuthenticated) showLoadingScreen.set(true); // Show loading screen on login
  });

  function handleVideoEnd() {
    showLoadingScreen.set(false); // Hide loading screen after video ends
  }


  function toggleOverlay() {
    isOpen.update(value => !value);
    console.log('toggleOverlay activated');
  }

</script>

<style>
/* Style.css or within <style> tag in Svelte component */
  .authenticated {
    height: 100vh;
    width: 100%;
    display: flex;
    justify-content: center;
    align-items: center;
    background: rgb(255, 255, 255);
    background: linear-gradient(90deg, rgb(255, 255, 255) rgb(255, 255, 255)5,1) 100%;
}

.unauthenticated {
    height: 100vh;
    width: 100%;
    display: flex;
    justify-content: center;
    align-items: center;
    background-image: url('/bg.webp');
    background-size: cover;
    background-repeat: no-repeat;
}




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

<div class="App" class:authenticated={$isAuthenticated} class:unauthenticated={!$isAuthenticated}>
  {#if $isAuthenticated}
<!--    {#if $showLoadingScreen}
      <LoadingScreen on:videoEnded={handleVideoEnd} />
    {/if} -->
    <div id="deck-gl-container" class="deckGLContainer">
      <DeckGLMap />
      <button class="kalaMapsSettingsButton material-icons" on:click={toggleOverlay}>build</button>
    </div>
    <SettingsOverlay />
  {:else}
    <LoginForm/>
  {/if}
</div>