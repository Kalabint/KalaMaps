<script>
  import { viewStateStore } from "../../DeckGL/kalaMapsConfig";
  import Accordion, { Panel, Header } from '@smui-extra/accordion';
  import Slider from '@smui/slider';
  import Button from '@smui/button';
  import Paper, { Content } from '@smui/paper';
  import { onDestroy } from 'svelte';
  import { easeCubicInOut } from 'd3-ease';

  let pitch = 0.000;
  let bearing = 0.000;

  // Subscribe to the viewStateStore and update local variables accordingly
  const unsubscribe = viewStateStore.subscribe(state => {
    pitch = state.pitch;
    // Correctly apply parseFloat to adjust the bearing's precision
    bearing = parseFloat(state.bearing.toFixed(14));
  });

// Ensure store is updated reactively whenever pitch or bearing change
// and apply transition effects
$: viewStateStore.update(state => ({
  ...state,
  pitch,
  bearing,
  transitionDuration: 100, // Duration in milliseconds
  transitionEasing: easeCubicInOut, // Easing function
  transitionInterruption: 'SNAP_TO_END'
}));


  onDestroy(unsubscribe);

  // Resets the pitch and bearing values
  function resetPitchViewState() {
    pitch = 0;
  }
  function resetBearingViewState() {
    bearing = 0.0; // Reset to default float value
  }
</script>

<div>
  <Paper variant="unelevated">
    <Content>
      General Settings, Loading Screen, etc.
    </Content>
  </Paper>
</div>

<style>
  .slider-container {
    padding: 16px;
  }
</style>

<div>
  <Paper variant="unelevated">
    <Content>
      <Header>Pitch</Header>
    </Content>
  </Paper>
</div>
<div class="slider-container">
  <Slider
    bind:value={pitch}
    min={0}
    max={60}
    step={0.000000000000001}
    discrete
    label="Pitch"
  />
  <Button outlined on:click={resetPitchViewState}>Reset Pitch</Button>
</div>
  <div>
    <Paper variant="unelevated">
      <Content>
        <Header>Rotation</Header>
      </Content>
    </Paper>
  </div>
  <div class="slider-container">
  <Slider
    bind:value={bearing}
    min={-180}
    max={180}
    step={0.0000000000000001}
    discrete
    label="Bearing"
  />
  <Button outlined on:click={resetBearingViewState}>Reset Rotation</Button>
</div>
