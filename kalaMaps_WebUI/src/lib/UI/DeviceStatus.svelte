<script lang="ts">
  import { onDestroy, afterUpdate, } from 'svelte';
  import { LiveData, followDevice } from "../store.js";

  let speedGauge, rpmGauge;
  let initAttempted = false;
  let ignitionOn = false;

  $: $followDevice, initGauges();

  function initGauges() {
  if ($followDevice && !initAttempted) {
    afterUpdate(() => {
      if (!speedGauge && document.getElementById('speed-gauge')) {
        speedGauge = new JustGage({
          id: "speed-gauge",
          value: 0,
          min: 0,
          max: 200,
          title: "Speed (km/h)",
        });
      }

      // Corrected approach to access LiveData based on clarified structure
      const positionData = Object.values($LiveData).find(pos => pos.deviceId === $followDevice);

      if ((ignitionOn == true) && !rpmGauge && document.getElementById('rpm-gauge')) {
        rpmGauge = new JustGage({
          id: "rpm-gauge",
          value: 0,
          min: 0,
          max: 6000,
          title: "RPM",
        });
      }

      initAttempted = true;
      updateGauges();
    });
  }
}


  $: $followDevice && $LiveData && (speedGauge || rpmGauge), updateGauges();

  function updateGauges() {
  const deviceId = $followDevice;
  if (!deviceId) return;


  const latestPosition = Object.values($LiveData.positions).find(pos => pos.deviceId === deviceId);

  if (!latestPosition) return;

  ignitionOn = latestPosition?.attributes?.ignition || false;

  // Update Speed Gauge
  const currentSpeedKmH = latestPosition.speed ? latestPosition.speed * 1.852 : 0;
  speedGauge?.refresh(currentSpeedKmH);

  // Update RPM Gauge based on ignition status
  if (ignitionOn && rpmGauge) {
    const rpmValue = latestPosition.attributes.io36 ?? 0; // Using io36 for RPM
    rpmGauge.refresh(rpmValue);
  }
}


  // Reactive block for handling gauge updates
  $: $followDevice && $LiveData && (speedGauge || rpmGauge), updateGauges();

  // Reactive block for handling device switches or follow device becoming null
  $: if (!$followDevice) {
    cleanupGauges();
    initAttempted = false;  // Reset initialization attempt flag only when follow device is null
  }

  // Reactive block for handling ignition changes
  $: if (ignitionOn === false) {
    cleanupRpmGauge();
  }

  function cleanupGauges() {
    // Cleanup for Speed Gauge
    if (speedGauge) {
      const speedGaugeElement = document.getElementById('speed-gauge');
      speedGaugeElement?.remove();
      speedGauge = null;
    }
    // Cleanup for RPM Gauge, moved to a separate function to handle based on ignition status
    cleanupRpmGauge();
  }

  function cleanupRpmGauge() {
    // Cleanup for RPM Gauge
    if (rpmGauge) {
      const rpmGaugeElement = document.getElementById('rpm-gauge');
      rpmGaugeElement?.remove();
      rpmGauge = null;
    }
  }


  onDestroy(() => {
    initAttempted = false;
    speedGauge = null;
    rpmGauge = null;
  });
</script>




{#if $followDevice}
    <div id="speed-gauge" class="gauge-container"></div>
    {#if ignitionOn}
        <div id="rpm-gauge" class="gauge-container" style="right: 10px;"></div>
    {/if}
{/if}




<style>
  .gauge-container {
    position: fixed;
    bottom: 0;
    left: 50%;
    transform: translateX(-50%);
    width: 300px;
    height: 160px;
    z-index: 1000;
    margin: auto;
    background: #fff;
    border-radius: 8px;
    box-shadow: 0 -2px 10px rgba(0,0,0,0.3);
  }
</style>
