<script>
    import { onMount, onDestroy } from "svelte";
    import { Deck } from "@deck.gl/core";
    import { GeoJsonLayer, BitmapLayer } from "@deck.gl/layers";
    import { TileLayer } from '@deck.gl/geo-layers';
    import { viewStateStore } from './store.js';


    // Variables
    let deck = null;
    let deckGLContainer = null;
    
    // Subscribe to the store
    let viewState;
    const unsubscribe = viewStateStore.subscribe(value => {
        viewState = value;
        if (deck) {
            deck.setProps({ viewState });
        }
    });

    // Configuration for kalaMaps
    const kalaMapsConfig = [
      { minZoom: 0, maxZoom: 5, layerName: 'kalaMaps_10000m_2880min' },
      { minZoom: 5, maxZoom: 9, layerName: 'kalaMaps_1000m_720min' },
      { minZoom: 9, maxZoom: 10, layerName: 'kalaMaps_500m_360min' },
      { minZoom: 10, maxZoom: 11, layerName: 'kalaMaps_250m_180min' },
      { minZoom: 11, maxZoom: 13, layerName: 'kalaMaps_125m_180min' },
      { minZoom: 13, maxZoom: 18, layerName: 'kalaMaps_30m_90min' },
      { minZoom: 18, maxZoom: 21, layerName: 'kalaMaps_15m_15min' },
      { minZoom: 21, maxZoom: 24, layerName: 'kalaMaps_LiveData' }
    ];

    // DeckGL Functions
    // Function to convert tile coordinates to WMS BBOX
    const tileToBBOX = (x, y, z) => {
      const n = Math.pow(2, z);
      const lon1 = x / n * 360.0 - 180.0;
      const lat1 = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180.0 / Math.PI;
      const lon2 = (x + 1) / n * 360.0 - 180.0;
      const lat2 = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 1) / n))) * 180.0 / Math.PI;
      return [lon1, lat2, lon2, lat1].join(',');
    };


    // Custom function to fetch WMS tiles for kalaMaps
    const fetchWMSTile = (x, y, z, layerName, kalaMaps_TimeRange) => {
      const baseUrl = "http://192.0.2.10:8085/geoserver/KalaMaps/wms";
      const params = {
        service: 'WMS',
        version: '1.1.0',
        request: 'GetMap',
    //    layers: 'kalaMaps_30m_15min',
        layers: layerName,
        styles: 'Speed based Styler',
        format: 'image/png',
        transparent: true,
        srs: 'EPSG:4326',
        TILEMATRIXSET: 'EPSG:4326_128',
        width: 128,
        height: 128,
        bbox: tileToBBOX(x, y, z),
        DIM_deviceid: '1,12,14,28,30,31,32,33,34,35,36,38', // Device IDs of the devices to be displayed
        time: kalaMaps_TimeRange, // Date range to be displayed
        dim_speed: '0:600' // Display speed range
      };

      const wmsUrl = `${baseUrl}?${new URLSearchParams(params).toString()}`;
      return wmsUrl;
    };


    // Layers
    // kalaMaps Layer
    const kalaMapsLayer = new TileLayer({
      id: 'kalaMapsLayer',
      getTileData: ({ index: { x, y, z } }) => {
        console.log(z)
        const config = kalaMapsConfig.find(c => z >= c.minZoom && z <= c.maxZoom);
        const kalaMaps_TimeRange = 'P6000D/PRESENT';
        if (config) {
          return fetchWMSTile(x, y, z, config.layerName, kalaMaps_TimeRange);
        }
        return null; // Example: Do not render a layer if no match is found.
      },
      maxZoom: 25,
      minZoom: 0,
      tileSize: 128,
      pickable: true,
      renderSubLayers: props => {
        const { bbox: { west, south, east, north } } = props.tile;
        return new BitmapLayer(props, {
          data: null,
          image: props.data,
          bounds: [west, south, east, north]
        });
      }
    });


    // kalaMaps Layer
    const kalaMapsLayer_Live = new TileLayer({
      id: 'kalaMapsLayer_Live',
      getTileData: ({ index: { x, y, z } }) => {
        console.log(z)
        const layerName = 'kalaMaps_LiveData';
        const kalaMaps_TimeRange = 'P1D/PRESENT';
          if (z > 17) {
            return fetchWMSTile(x, y, z, layerName, kalaMaps_TimeRange);
          }
          return null; // Example: Do not render a if zoom level is less than X
      },
      maxZoom: 25,
      minZoom: 0,
      tileSize: 128,
      pickable: true,
      renderSubLayers: props => {
        const { bbox: { west, south, east, north } } = props.tile;
        return new BitmapLayer(props, {
          data: null,
          image: props.data,
          bounds: [west, south, east, north]
        });
      }
    });


    // OpenStreetMap Layer
    const osmLayer = new TileLayer({
      id: 'osmTileLayer',
      data: 'https://c.tile.openstreetmap.org/{z}/{x}/{y}.png',
      maxZoom: 19,
      minZoom: 0,
      tileSize: 256,
      pickable: true,
      renderSubLayers: props => {
        const { bbox: { west, south, east, north } } = props.tile;
        return new BitmapLayer(props, {
          data: null,
          image: props.data,
          bounds: [west, south, east, north]
        });
      }
    });

    onMount(() => {
        render();
    });

    function render() {
    if (deckGLContainer) {
        if (!deck) {
            deck = new Deck({
              parent: deckGLContainer,
              width: window.innerWidth,
              height: window.innerHeight,
              initialViewState: viewState,
              controller: true,
              onViewStateChange: ({ viewState }) => {
                  viewStateStore.set(viewState);
              },
              layers: [osmLayer, kalaMapsLayer, kalaMapsLayer_Live],
              // ... other Deck properties
            });
        } else {
            updateDeckSize();
        }
    }
}


      function updateDeckSize() {
        if (deck && deckGLContainer) {
            const { width, height } = deckGLContainer.getBoundingClientRect();
            deck.setProps({
                width,
                height
            });
    }
}

window.addEventListener('resize', updateDeckSize);


    onDestroy(() => {
      unsubscribe();
      window.removeEventListener('resize', updateDeckSize); // Remove listener
    });

    $: if (deck) {
    deck.setProps({ viewState });
    }


</script>


<div bind:this={deckGLContainer} class="deck-gl-container">
  <!-- Additional UI elements can be added here -->
</div>


<style>
  .deck-gl-container {
      width: 100vw;
      height: 100vh;
      position: relative;
  }
  </style>
