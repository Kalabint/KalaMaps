<script>
  import { writable } from 'svelte/store';
  import Accordion, { Panel, Header, Content } from '@smui-extra/accordion';
  import { kalaMapLayerSettings } from '../../DeckGL/kalaMapsConfig.js';

  function updateLayerStyle(layerKey, selectedStyleName) {
    kalaMapLayerSettings.update($settings => {
      let newSettings = { ...$settings };
      const styleIndex = newSettings.GEOSERVER[layerKey].WMS.styles.findIndex(style => style === selectedStyleName);
      if (styleIndex !== -1) {
        newSettings.GEOSERVER[layerKey].WMS.styles_index = styleIndex;
      }
      return newSettings;
    });
  }
</script>

<div class="accordion-container">
  <Accordion>
    {#each Object.keys($kalaMapLayerSettings.GEOSERVER) as layerKey}
      <Panel>
        <Header>{layerKey}</Header>
        <Content>
          <div>
            <label for="style-select-{layerKey}">Style:</label>
            <select id="style-select-{layerKey}" on:change={(e) => updateLayerStyle(layerKey, e.target.value)}>
              {#each $kalaMapLayerSettings.GEOSERVER[layerKey].WMS.styles as style, index}
                <option value={style} selected={index === $kalaMapLayerSettings.GEOSERVER[layerKey].WMS.styles_index}>{style}</option>
              {/each}
            </select>
          </div>
        </Content>
      </Panel>
    {/each}
  </Accordion>
</div>
