<script lang="ts">
    import { onDestroy, afterUpdate } from 'svelte';
    import { LiveData, followDevice } from "../store.js";
  
    let gauge;
    let initAttempted = false;
  
    $: $followDevice, initGauge();
  
    function initGauge() {
      if ($followDevice && !initAttempted) {
        afterUpdate(() => {
          if (!gauge && document.getElementById('gauge')) {
            gauge = new JustGage({
              id: "gauge",
              value: 0,
              min: 0,
              max: 200,
              title: "Speed (km/h)",
              // additional options...
            });
            initAttempted = true;
            updateGauge();
          }
        });
      }
    }
  
    $: ($LiveData && gauge), updateGauge();
  
    if (!$followDevice && gauge) {
  // Remove the gauge from DOM manually if JustGage doesn't support cleanup
  document.getElementById('gauge')?.remove();
  gauge = null;
  initAttempted = false;
}

  
  
    function updateGauge() {
      const deviceId = $followDevice;
      const latestPosition = deviceId && Object.values($LiveData.positions).find(pos => pos.deviceId === deviceId);
      if (latestPosition && gauge) {
        const currentSpeedKmH = latestPosition.speed * 1.852; // Convert knots to km/h
        console.log('Updating gauge with speed:', currentSpeedKmH);
        gauge.refresh(currentSpeedKmH);
      }
    }
  
    onDestroy(() => {
      initAttempted = false;
    });
  </script>
  
  <style>
    .gauge-container {
      position: fixed;
      bottom: 0;
      left: 50%;
      transform: translateX(-50%);
      width: 300px;
      height: 160px;
      z-index: 1000; /* Ensure it overlays other content */
      margin: auto;
      background: #fff; /* Adjust background as needed */
      border-radius: 8px; /* Optional: adds rounded corners */
      box-shadow: 0 -2px 10px rgba(0,0,0,0.3); /* Optional: adds shadow for better separation */
    }
  </style>
  
  {#if $followDevice}
    <div id="gauge" class="gauge-container"></div>
  {/if}