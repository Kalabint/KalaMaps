<script lang="ts">
  import { onDestroy, afterUpdate, onMount } from 'svelte';
  import { LiveData, followDevice } from "../store.js";
  import DataTable, { Head, Body, Row, Cell } from '@smui/data-table';

  let speedGauge, rpmGauge;
  let initAttempted = false;
  let ignitionOn = false;
  let rpmShouldDisplay = false;

  function updateDisplayConditions() {
    const screenWidth = window.innerWidth;
    rpmShouldDisplay = screenWidth > 800; // Example breakpoint for RPM gauge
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
      rpmGauge = null;
    }
  }


  onDestroy(() => {
    initAttempted = false;
    speedGauge = null;
    rpmGauge = null;
    window.removeEventListener('resize', updateDisplayConditions);
  });











  let justGaugeTurboRamp = {
  "percents": true,
  "ranges": [
    {
      "color": "#30123b",
      "lo": 0,
      "hi": 1
    },
    {
      "color": "#33184a",
      "lo": 1,
      "hi": 2
    },
    {
      "color": "#36215f",
      "lo": 2,
      "hi": 3
    },
    {
      "color": "#38276d",
      "lo": 3,
      "hi": 4
    },
    {
      "color": "#3b2f80",
      "lo": 4,
      "hi": 5
    },
    {
      "color": "#3d358b",
      "lo": 5,
      "hi": 6
    },
    {
      "color": "#3f3e9c",
      "lo": 6,
      "hi": 7
    },
    {
      "color": "#4143a7",
      "lo": 7,
      "hi": 8
    },
    {
      "color": "#424bb5",
      "lo": 8,
      "hi": 9
    },
    {
      "color": "#4454c3",
      "lo": 9,
      "hi": 10
    },
    {
      "color": "#4559cb",
      "lo": 10,
      "hi": 11
    },
    {
      "color": "#4661d6",
      "lo": 11,
      "hi": 12
    },
    {
      "color": "#4666dd",
      "lo": 12,
      "hi": 13
    },
    {
      "color": "#476ee6",
      "lo": 13,
      "hi": 14
    },
    {
      "color": "#4773eb",
      "lo": 14,
      "hi": 15
    },
    {
      "color": "#477bf2",
      "lo": 15,
      "hi": 16
    },
    {
      "color": "#4680f6",
      "lo": 16,
      "hi": 17
    },
    {
      "color": "#4687fb",
      "lo": 17,
      "hi": 18
    },
    {
      "color": "#448ffe",
      "lo": 18,
      "hi": 19
    },
    {
      "color": "#4294ff",
      "lo": 19,
      "hi": 20
    },
    {
      "color": "#3e9bfe",
      "lo": 20,
      "hi": 21
    },
    {
      "color": "#3ba0fd",
      "lo": 21,
      "hi": 22
    },
    {
      "color": "#37a8fa",
      "lo": 22,
      "hi": 23
    },
    {
      "color": "#33adf7",
      "lo": 23,
      "hi": 24
    },
    {
      "color": "#2eb4f2",
      "lo": 24,
      "hi": 25
    },
    {
      "color": "#28bceb",
      "lo": 25,
      "hi": 26
    },
    {
      "color": "#25c0e7",
      "lo": 26,
      "hi": 27
    },
    {
      "color": "#20c7df",
      "lo": 27,
      "hi": 28
    },
    {
      "color": "#1ecbda",
      "lo": 28,
      "hi": 29
    },
    {
      "color": "#1ad2d2",
      "lo": 29,
      "hi": 30
    },
    {
      "color": "#19d5cd",
      "lo": 30,
      "hi": 31
    },
    {
      "color": "#18dbc5",
      "lo": 31,
      "hi": 32
    },
    {
      "color": "#18dec0",
      "lo": 32,
      "hi": 33
    },
    {
      "color": "#19e3b9",
      "lo": 33,
      "hi": 34
    },
    {
      "color": "#1de7b2",
      "lo": 34,
      "hi": 35
    },
    {
      "color": "#20eaac",
      "lo": 35,
      "hi": 36
    },
    {
      "color": "#27eea4",
      "lo": 36,
      "hi": 37
    },
    {
      "color": "#2cf09e",
      "lo": 37,
      "hi": 38
    },
    {
      "color": "#35f394",
      "lo": 38,
      "hi": 39
    },
    {
      "color": "#3cf58e",
      "lo": 39,
      "hi": 40
    },
    {
      "color": "#46f884",
      "lo": 40,
      "hi": 41
    },
    {
      "color": "#4ef97d",
      "lo": 41,
      "hi": 42
    },
    {
      "color": "#59fb73",
      "lo": 42,
      "hi": 43
    },
    {
      "color": "#65fd69",
      "lo": 43,
      "hi": 44
    },
    {
      "color": "#6dfe62",
      "lo": 44,
      "hi": 45
    },
    {
      "color": "#79fe59",
      "lo": 45,
      "hi": 46
    },
    {
      "color": "#80ff53",
      "lo": 46,
      "hi": 47
    },
    {
      "color": "#8bff4b",
      "lo": 47,
      "hi": 48
    },
    {
      "color": "#92ff47",
      "lo": 48,
      "hi": 49
    },
    {
      "color": "#9cfe40",
      "lo": 49,
      "hi": 50
    },
    {
      "color": "#a4fc3c",
      "lo": 50,
      "hi": 51
    },
    {
      "color": "#a9fb39",
      "lo": 51,
      "hi": 52
    },
    {
      "color": "#b1f936",
      "lo": 52,
      "hi": 53
    },
    {
      "color": "#b7f735",
      "lo": 53,
      "hi": 54
    },
    {
      "color": "#bef434",
      "lo": 54,
      "hi": 55
    },
    {
      "color": "#c3f134",
      "lo": 55,
      "hi": 56
    },
    {
      "color": "#cbed34",
      "lo": 56,
      "hi": 57
    },
    {
      "color": "#d0ea34",
      "lo": 57,
      "hi": 58
    },
    {
      "color": "#d7e535",
      "lo": 58,
      "hi": 59
    },
    {
      "color": "#dde037",
      "lo": 59,
      "hi": 60
    },
    {
      "color": "#e1dd37",
      "lo": 60,
      "hi": 61
    },
    {
      "color": "#e7d739",
      "lo": 61,
      "hi": 62
    },
    {
      "color": "#ebd339",
      "lo": 62,
      "hi": 63
    },
    {
      "color": "#efcd3a",
      "lo": 63,
      "hi": 64
    },
    {
      "color": "#f2c93a",
      "lo": 64,
      "hi": 65
    },
    {
      "color": "#f6c33a",
      "lo": 65,
      "hi": 66
    },
    {
      "color": "#f8be39",
      "lo": 66,
      "hi": 67
    },
    {
      "color": "#fbb838",
      "lo": 67,
      "hi": 68
    },
    {
      "color": "#fcb136",
      "lo": 68,
      "hi": 69
    },
    {
      "color": "#fdac34",
      "lo": 69,
      "hi": 70
    },
    {
      "color": "#fea431",
      "lo": 70,
      "hi": 71
    },
    {
      "color": "#fe9e2f",
      "lo": 71,
      "hi": 72
    },
    {
      "color": "#fe962b",
      "lo": 72,
      "hi": 73
    },
    {
      "color": "#fe9029",
      "lo": 73,
      "hi": 74
    },
    {
      "color": "#fc8725",
      "lo": 74,
      "hi": 75
    },
    {
      "color": "#fb7e21",
      "lo": 75,
      "hi": 76
    },
    {
      "color": "#f9781e",
      "lo": 76,
      "hi": 77
    },
    {
      "color": "#f76f1a",
      "lo": 77,
      "hi": 78
    },
    {
      "color": "#f56918",
      "lo": 78,
      "hi": 79
    },
    {
      "color": "#f26014",
      "lo": 79,
      "hi": 80
    },
    {
      "color": "#f05b12",
      "lo": 80,
      "hi": 81
    },
    {
      "color": "#ec530f",
      "lo": 81,
      "hi": 82
    },
    {
      "color": "#ea4e0d",
      "lo": 82,
      "hi": 83
    },
    {
      "color": "#e5470b",
      "lo": 83,
      "hi": 84
    },
    {
      "color": "#e14109",
      "lo": 84,
      "hi": 85
    },
    {
      "color": "#dd3d08",
      "lo": 85,
      "hi": 86
    },
    {
      "color": "#d83706",
      "lo": 86,
      "hi": 87
    },
    {
      "color": "#d43305",
      "lo": 87,
      "hi": 88
    },
    {
      "color": "#ce2d04",
      "lo": 88,
      "hi": 89
    },
    {
      "color": "#ca2a04",
      "lo": 89,
      "hi": 90
    },
    {
      "color": "#c32503",
      "lo": 90,
      "hi": 91
    },
    {
      "color": "#be2102",
      "lo": 91,
      "hi": 92
    },
    {
      "color": "#b71d02",
      "lo": 92,
      "hi": 93
    },
    {
      "color": "#af1801",
      "lo": 93,
      "hi": 94
    },
    {
      "color": "#a91601",
      "lo": 94,
      "hi": 95
    },
    {
      "color": "#a11201",
      "lo": 95,
      "hi": 96
    },
    {
      "color": "#9b0f01",
      "lo": 96,
      "hi": 97
    },
    {
      "color": "#920b01",
      "lo": 97,
      "hi": 98
    },
    {
      "color": "#8b0902",
      "lo": 98,
      "hi": 99
    },
    {
      "color": "#810602",
      "lo": 99,
      "hi": 100
    },
    {
      "color": "#7a0403",
      "lo": 100,
      "hi": 100
    }
  ]
};



</script>




{#if $followDevice}
    <div class="dashboard">
        <div id="speed-gauge" class="gauge-container"></div>
        {#if rpmShouldDisplay}
            <div id="rpm-gauge" class="gauge-container" style="right: 0;"></div>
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

  .gauge-container {
    flex: none;
    background: #fff;
    border-radius: 2px;
    box-shadow: 0 -2px 10px rgba(0,0,0,0.3);
    margin: 0 0px;
  }

  .gauge-container {
    width: 300px;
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