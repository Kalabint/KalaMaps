<script lang="ts">
  import { onMount } from 'svelte';
  import Snackbar, { Actions, Label } from '@smui/snackbar';
  import { writable } from 'svelte/store';
  import Banner from '@smui/banner';
  import Button from '@smui/button';
  import { authorizedNetwork, websocket_connection_lost } from '../store.js';
  import { authorizedNetworkCheck } from '../script/init.js';
  import { get } from 'svelte/store';
 
  let BannerWS_Lost = writable<boolean>(false);
  let BannerGeoserverError = writable<boolean>(false);

  onMount(() => {
    console.log('Status Message Component mounted');
  });

  function manualReconnect() {
    console.log('Attempting to reconnect...');
    websocket_connection_lost.set(false);
  }

  // React to WebSocket loss
  $: if ($websocket_connection_lost) {
    BannerWS_Lost.set(true);
    console.log('WebSocket connection lost, showing banner');
  }

  $: if (!$websocket_connection_lost) {
    BannerWS_Lost.set(false);
  }

  // React to unauthorized network access
  $: if ($authorizedNetwork == false) {
    console.log('Unauthorized network detected, showing banner');
    BannerGeoserverError.set(true);
  }

  async function RetryGeoserverCheck() {
    await authorizedNetworkCheck();
    let authorized_NetworkVAR = get(authorizedNetwork);
    if (!authorized_NetworkVAR) {
    console.log("Network not authorized, showing banner");
    setTimeout(() => BannerGeoserverError.set(true), 1000);  // Delayed update for Ratelimiting --> see autoclose in div banner code below
}
 else {
        console.log("Network authorized, hiding banner");
        BannerGeoserverError.set(false);
    }
}

</script>

<div class="MessageBannerClass">
<!-- Banner for WebSocket Connection Loss -->
<Banner bind:open={$BannerWS_Lost}>
  <Label slot="label">WebSocket connection lost. Attempting to reconnect...</Label>
  <svelte:fragment slot="actions">
    <Button on:click={manualReconnect}>Reconnect</Button>
  </svelte:fragment>
</Banner>

<!-- Banner for Unauthorized Network -->
<Banner bind:open={$BannerGeoserverError} autoClose={true}>
  <Label slot="label">Unauthorized network. Historical Data not available. Please switch networks or contact support.</Label>
  <svelte:fragment slot="actions">
    <Button on:click={RetryGeoserverCheck}>Retry</Button>
  </svelte:fragment>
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