<script lang="ts">
  import { onDestroy, afterUpdate, onMount } from 'svelte';
  import { LiveData, followDevice } from "../store.js";
  import DataTable, { Head, Body, Row, Cell } from '@smui/data-table';

  let speedGauge, rpmGauge;
  let initAttempted = false;
  let ignitionOn = false;
  let rpmShouldDisplay = false;
  let telemetryShouldDisplay = false;

  function updateDisplayConditions() {
    const screenWidth = window.innerWidth;
    rpmShouldDisplay = screenWidth > 800; // Example breakpoint for RPM gauge
    telemetryShouldDisplay = screenWidth > 1200; // Example breakpoint for telemetry table
  }


  onMount(() => {
    window.addEventListener('resize', updateDisplayConditions);
    updateDisplayConditions();
  });


  $: $followDevice, initGauges();

  function initGauges() {
  if ($followDevice && !initAttempted) {
    afterUpdate(() => {
      if (!speedGauge && document.getElementById('speed-gauge')) {
        speedGauge = new JustGage({
          id: "speed-gauge",
          pointer: true,
          decimals: 2,
          value: 0,
          min: 0,
          max: 200,
          label: "Speed (km/h)",
          gaugeWidthScale: 0.6,
          counter: true,
          customSectors: [justGaugeTurboRamp],
        });
      }

      // Corrected approach to access LiveData based on clarified structure
      const positionData = Object.values($LiveData).find(pos => pos.deviceId === $followDevice);

      if ((ignitionOn == true) && !rpmGauge && document.getElementById('rpm-gauge')) {
        rpmGauge = new JustGage({
          id: "rpm-gauge",
          value: 0,
          pointer: true,
          min: 0,
          max: 6000,
          label: "RPM",
          counter: true,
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

  $: if (!$followDevice || !rpmShouldDisplay) {
    cleanupGauges();
  }

  $: if (!telemetryShouldDisplay) {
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
    if (rpmGauge) {
      const rpmGaugeElement = document.getElementById('rpm-gauge');
      rpmGaugeElement?.remove();
      const telemetrytableElement = document.getElementById('telemetry-table');
      telemetrytableElement?.remove();
      rpmGauge = null;
    }
  }


  onDestroy(() => {
    initAttempted = false;
    speedGauge = null;
    rpmGauge = null;
    window.removeEventListener('resize', updateDisplayConditions);
  });


    // Assuming you have some mechanism to fetch or otherwise provide this data
    const io32 = 79; // Coolant temperature
  const io39 = 29; // Intake Air Temperature
  const io41 = 14; // Throttle Position
  const io53 = 22; // Ambient Air Temperature
  const power = 14.789; // Lead Acid Battery Voltage
</script>




{#if $followDevice}
    <div class="dashboard">
        <div id="speed-gauge" class="gauge-container"></div>
        {#if rpmShouldDisplay}
            <div id="rpm-gauge" class="gauge-container" style="right: 0;"></div>
        {/if}
        {#if telemetryShouldDisplay}
            <div id="telemetry-table" class="telemetry-container">
              <div class="data-table">
                {#if io32}
                  <div class="data-cell">
                    <div class="label">Coolant Temp (°C)</div>
                    <div class="value">{io32}</div>
                  </div>
                {/if}
                {#if io39}
                  <div class="data-cell">
                    <div class="label">Intake Air Temp (°C)</div>
                    <div class="value">{io39}</div>
                  </div>
                {/if}
                {#if io41}
                  <div class="data-cell">
                    <div class="label">Throttle Position (%)</div>
                    <div class="value">{io41}</div>
                  </div>
                {/if}
                {#if io53}
                  <div class="data-cell">
                    <div class="label">Ambient Air Temp (°C)</div>
                    <div class="value">{io53}</div>
                  </div>
                {/if}
                {#if power}
                  <div class="data-cell">
                    <div class="label">Battery Voltage (V)</div>
                    <div class="value">{power}</div>
                  </div>
                {/if}
              </div>
            </div>
            {/if}
        </div>
    {/if}



<style>
  .dashboard {
    position: fixed;
    bottom: 0;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    justify-content: center;
    width: auto;
    height: 160px;
    z-index: 1000;
  }

  .gauge-container, .telemetry-container {
    flex: none;
    background: #fff;
    border-radius: 8px;
    box-shadow: 0 -2px 10px rgba(0,0,0,0.3);
    margin: 0 5px;
  }

  .gauge-container {
    width: 300px;
  }

  .telemetry-container {
    width: auto;
    padding: 10px;
    overflow-x: auto;
  }

  .data-table {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-around;
  padding: 10px;
}
.data-cell {
  background: #fff;
  border-radius: 8px;
  box-shadow: 0 2px 10px rgba(0,0,0,0.2);
  margin: 5px;
  padding: 10px;
  flex: 1 1 150px; /* Adjust size as needed */
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
}
.label {
  font-size: 14px;
  color: #666;
}
.value {
  font-size: 18px;
  font-weight: bold;
}

</style>
