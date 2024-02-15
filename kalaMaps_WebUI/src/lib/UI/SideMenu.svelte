<script>
  import { slide } from 'svelte/transition';
  import { isOpen } from '../store.js';
  import { get, writable } from 'svelte/store';
  import { kalaMapLayerSettings } from '../DeckGL/kalaMapsConfig.js';
  import LayerConfig from './MenuTabs/LayerConfig.svelte';
  import DeviceCfg from './MenuTabs/DeviceCFG.svelte';
  import TimeRangeCfg from './MenuTabs/TimeRangeCFG.svelte';

  // SMUI Imports
  import Button from '@smui/button';
  import Tab, { Label } from '@smui/tab';
  import TabBar from '@smui/tab-bar';
  import Paper, { Content } from '@smui/paper';
  import TopAppBar, { Row, Section, Title } from '@smui/top-app-bar';

  let active = 'Layer';

</script>

<div class="side-menu_top" in:slide={{duration: 300}} out:slide={{duration: 300}} class:visible={$isOpen}>
  <div class="top-app-bar-container flexor">
    <TopAppBar variant="static">
      <Row>
        <Section>
          <Title>KalaMaps Settings Panel</Title>
        </Section>
      </Row>
    </TopAppBar>
    </div>
  <div class="side-menu">
  <div>
    <!--
      Note: tabs must be unique. (They cannot === each other.)
    -->
    <TabBar tabs={['Layer', 'Date', 'Devices', 'Config']} let:tab bind:active>
      <!-- Note: the `tab` property is required! -->
      <Tab {tab}>
        <Label>{tab}</Label>
      </Tab>
    </TabBar>
    {#if active === 'Layer'}
      <LayerConfig />
    {:else if active === 'Date'}
        <TimeRangeCfg />
    {:else if active === 'Devices'}
      <DeviceCfg />
    {:else if active === 'Config'}
      <Paper variant="unelevated">
        <Content>
          General Settings, Loading Screen, etc.
        </Content>
      </Paper>
    {/if}
   
    <div style="margin-top: 1em;">
      <div>Programmatically select:</div>
      {#each ['Layer', 'Date', 'Devices', 'Config'] as tab}
        <Button on:click={() => (active = tab)}><Label>{tab}</Label></Button>
      {/each}
    </div>
    <Button><Label>Save settings</Label></Button>
  </div>
</div>
</div>

<style>

.side-menu_top {
    width: fit-content;
    position: fixed;
    left: 0px;
    top: 75px;
    bottom: 60px;
    transform: translateX(-100%);
    transition: transform 0.3s ease;
    z-index: 100;
    background-color: white; /* Ensure visibility */
    display: flex;
    flex-direction: column;
  }

  .side-menu {
    padding: 1rem; /* Add some padding */
    gap: 1rem; /* Add space between elements */
  }
  .visible {
    transform: translateX(0%);
  }

  .top-app-bar-container {
    width: 100%;
    height: 40px;
    border: 0px solid
      var(--mdc-theme-text-hint-on-background, rgba(0, 0, 0, 0.1));
    margin: 0 18px 18px 0;
    background-color: var(--mdc-theme-background, rgb(2, 225, 255));
 
    overflow: auto;
    display: inline-block;
  }
</style>
