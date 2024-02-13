<script>
  import { onMount, setContext } from "svelte";
  import { isOpen, isAuthenticated } from './lib/store.js';
  import LoginForm from "./lib/UI/LoginForm.svelte";
  import DeckGLMap from './lib/DeckGL/DeckGLMap.svelte';
  import SettingsOverlay from './lib/UI/SideMenu.svelte';
  import { key as userContextKey, initialValue as userContextInitialValue, userFeedback } from './lib/store.js';
  import { get } from 'svelte/store';


  function toggleOverlay() {
    isOpen.update(value => !value);
    console.log('toggleOverlay activated');
  }

  onMount(() => {
    setContext(userContextKey, userContextInitialValue);
  });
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
    background-image: url('/public/bg.webp');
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
    <div id="deck-gl-container" class="deckGLContainer">
      <DeckGLMap />
      <button class="kalaMapsSettingsButton material-icons" on:click={toggleOverlay}>build</button>
      <SettingsOverlay />
    </div>
  {:else}
    <section>
      <LoginForm/>
    </section>
  {/if}
</div>
