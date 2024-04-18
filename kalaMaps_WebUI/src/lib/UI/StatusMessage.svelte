<script lang="ts">
  import { onMount } from 'svelte';
  import Snackbar, { Actions, Label } from '@smui/snackbar';
  import { writable } from 'svelte/store';
  import Banner from '@smui/banner';
  import Button from '@smui/button';
  import { authorizedNetwork, websocket_connection_lost } from '../store.js';
 
  


  let BannerWS_Lost = false;
  let BannerGeoserverError = false;

  onMount(() => {
    console.log('Status Message Component mounted');
  });

  function manualReconnect() {
    console.log('Attempting to reconnect...');
    websocket_connection_lost.set(false);
  }

  // React to WebSocket loss
  $: if ($websocket_connection_lost) {
    BannerWS_Lost = true;
    console.log('WebSocket connection lost, showing banner');
  }

  $: if (!$websocket_connection_lost) {
    BannerWS_Lost = false;
  }

  // React to unauthorized network access
  $: if (!$authorizedNetwork) {
    console.log('Unauthorized network detected, showing banner');
    BannerGeoserverError = true;
  }
  else {
    BannerGeoserverError = false;
  }

</script>

<div class="MessageBannerClass">
  <!-- Banner for WebSocket Connection Loss -->
  <Banner bind:open={BannerWS_Lost}>
    <Label slot="label">WebSocket connection lost. Attempting to reconnect...</Label>
    <svelte:fragment slot="actions">
      <Button on:click={manualReconnect}>Reconnect</Button>
    </svelte:fragment>
  </Banner>

  <!-- Banner for Unauthorized Network -->
  <Banner bind:open={BannerGeoserverError}>
    <Label slot="label">Unauthorized network. Please switch networks or contact support.</Label>
  </Banner>
</div>


<style>
  .MessageBannerClass {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    z-index: 1050;
    display: flex;
    flex-direction: column;
    align-items: center;
    background: linear-gradient(to right, #ff7e5f, #feb47b);
    color: white;
  }
</style>