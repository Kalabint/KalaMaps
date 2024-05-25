<script lang=ts>
    import { onMount, onDestroy } from "svelte";
    import { Deck } from "@deck.gl/core";
    import { GeoJsonLayer, BitmapLayer, ScatterplotLayer, IconLayer, PathLayer } from "@deck.gl/layers";
    import { TileLayer } from '@deck.gl/geo-layers';
    import { kalaMapsLayerConfig, kalaMapLayerSettings, scatterplot_data, iconLayer_data, viewStateStore, routeLayerData, routePoints } from './kalaMapsConfig.js';
    import { get } from 'svelte/store';
    import { processData } from "../script/dataProcessing.js";
    import { LiveData, selectedDeviceIDs, authorizedNetwork } from "../store.js";
    import { handleMapClick } from '../script/osrm_router.js';


    // Variables
    let deck = null;
    let deckGLContainer = null;

// React to Data Changes
      $: if ($LiveData) {
        processData();
        render();
    }

    
     // Subscribe to the viewStateStore
    let viewState;
    const unsubscribeViewState = viewStateStore.subscribe(value => {
        viewState = value;
        if (deck) {
            deck.setProps({ viewState });
        }
    });

  // Reactive statement to automatically react to changes in kalaMapLayerSettings
  $: {
    if ($kalaMapLayerSettings && deck) {
      const layers = createLayers(); // Dynamically create layers based on current $kalaMapLayerSettings
      deck.setProps({layers}); // Explicitly update the deck instance with new layers [THIS ISN'T WORKING]
    }
  };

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
const fetchWMSTile = (x, y, z, kmlayerConfig) => {
      // Check if selectedDeviceIDs is empty and set DIM_deviceid accordingly
      const selectedIDs = get(selectedDeviceIDs);
      const DIM_deviceid = selectedIDs.length > 0 ? selectedIDs.join(',') : kmlayerConfig.WMS.DIM_deviceid;
      const baseUrl = kmlayerConfig.baseUrl;
      const params = {
        service: 'WMS',
        version: '1.1.0',
        request: 'GetMap',
        layers: kmlayerConfig.WMS.layers,
        styles: kmlayerConfig.WMS.SLD_Config.styles[kmlayerConfig.WMS.SLD_Config.styles_index],
        format: 'image/png',
        transparent: 'true',
        srs: kmlayerConfig.WMS.srs,
        TILEMATRIXSET: kmlayerConfig.WMS.TILEMATRIXSET,
        width: kmlayerConfig.WMS.width,
        height: kmlayerConfig.WMS.height,
        bbox: tileToBBOX(x, y, z),
        DIM_deviceid,
        ...(kmlayerConfig.WMS.TimeRange_Config.Current_TimeRange && { time: kmlayerConfig.WMS.TimeRange_Config.Current_TimeRange }), // Conditional inclusion
        ...(kmlayerConfig.WMS.dim_speed && { dim_speed: kmlayerConfig.WMS.dim_speed }) // Conditional inclusion
      };

      const wmsUrl = `${baseUrl}?${new URLSearchParams(params).toString()}`;
      return wmsUrl;
    };



function createLayers() {
  const settings = get(kalaMapLayerSettings); // Retrieve current settings from Svelte store
  let layers = {};



    // OpenStreetMap Layer
    layers['osmLayer'] = new TileLayer({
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


  if (settings) {
    // Iterate through each layer configuration in GEOSERVER settings
    Object.entries(settings.GEOSERVER).forEach(([ConfigLayerKey, cfgContent]) => {
      const kmlayerConfig = cfgContent;
      const GeoServerlayerName = '';
      // Dynamically construct each layer based on its configuration
      layers[ConfigLayerKey] = new TileLayer({
        id: kmlayerConfig.deckgl.id,
        getTileData: ({ index: { x, y, z } }) => {
          // Assume kalaMapsLayerConfig is an array of configurations, each with a minZoom, maxZoom, and layerName
          let shouldAdjustLayerVisibility = kmlayerConfig.layerToggle === true;
          if (shouldAdjustLayerVisibility == true){
            const GeoServerlayerName = kalaMapsLayerConfig.find(c => z >= c.minZoom && z <= c.maxZoom);
            kmlayerConfig.WMS.layers = GeoServerlayerName.layerName;
          };
          const authorizedNetworkCheck = get(authorizedNetwork);
          if (authorizedNetworkCheck == true) {
            if (z >= kmlayerConfig.minVisibleZoom && z <= kmlayerConfig.maxVisibleZoom) {
              return fetchWMSTile(x, y, z, kmlayerConfig);
            }
          }
          return null; // Return null if zoom level is outside the specified range
      },

        maxZoom: kmlayerConfig.deckgl.maxZoom || 25,
        minZoom: kmlayerConfig.deckgl.minZoom || 0,
        tileSize: kmlayerConfig.deckgl.tileSize || 128,
        pickable: kmlayerConfig.deckgl.true || true,
        renderSubLayers: props => {
          const { bbox: { west, south, east, north } } = props.tile;
          return new BitmapLayer(props, {
            data: null,
            image: props.data,
            bounds: [west, south, east, north]
          });
        }
      });
    });
  } else {
    console.log('GEOSERVER settings are not available.');
  }
 
  // Creating Route Layers
  const routeDataLayers = get(routeLayerData);
  if (routeDataLayers.length) {
    routeDataLayers.forEach(layerConfig => {
      layers[layerConfig.id] = new PathLayer(layerConfig);
    });
  }

    // Scatterplot Layer, all positions from Websocket
    const dgl_scatterplot_data = get(scatterplot_data);
    layers['scatterplotLayer'] = new ScatterplotLayer({
    id: 'scatterplot-layer',
    data: dgl_scatterplot_data,
    getPosition: d => d.position,
    getRadius: d => d.size,
    getFillColor: d => d.color,
    radiusMinPixels: 2,
    pickable: false
  });

  // Device Icon Layer
  const ICON_MAPPING = {
    marker: {x: 0, y: 0, width: 128, height: 128, mask: true, anchorY: 128} // AnchorY for positioning ontop of the Datapoint
  };
  const dgl_lastPositions_data = get(iconLayer_data)
  layers['LastLocationLayer'] = new IconLayer({
    id: 'Last_Location-layer',
    data: dgl_lastPositions_data,
    pickable: true,
    iconAtlas: 'https://raw.githubusercontent.com/visgl/deck.gl-data/master/website/icon-atlas.png',
    iconMapping: ICON_MAPPING,
    getIcon: d => 'marker', // Which Sprite to get
    sizeUnits: 'meters', // Allows for Distance based Icon Scaling in Combination with Size{Min/Max}Pixels and SizeScale
    sizeScale: 15,
    sizeMinPixels: 30,
    sizeMaxPixels: 75,
    getPosition: d => d.coordinates,
    getSize: d => d.size, // Directly uses 'size' from your data
    getColor: d => d.color // Directly uses 'color' from your data
  });




    // Convert the layers object to an array as required by Deck.GL
    return Object.values(layers);
    }

    onMount(() => {
        render();
    });

    function render() {
    if (deckGLContainer) {
        const layers = createLayers(); // Dynamically create layers based on current settings

        if (!deck) {
            deck = new Deck({
              onClick: handleMapClick, // Use the handleMapClick function
              parent: deckGLContainer,
              width: window.innerWidth,
              height: window.innerHeight,
              depthTest: false,
	            maxPitch: 120,
              initialViewState: viewState,
	            controller: {inertia: true, touchRotate: false},
              onViewStateChange: ({ viewState }) => {
                  viewStateStore.set(viewState);
              },
              layers, // Use dynamically created layers
              getTooltip: ({ object }) => {
               if (object && object.coordinates && object.coordinates.length >= 2) {
                 return {
                text: `Device: ${object.name}(ID: ${object.deviceId})\nLocation: (${object.coordinates[1]}, ${object.coordinates[0]})`,
                style: {
                  backgroundColor: 'rgba(255, 255, 255, 0.9)',
                  fontSize: '12px',
                  color: 'rgb(0, 0, 0)',
                  padding: '5px',
                  borderRadius: '8px'
                }
                 };
               }
               return null; // or return a default tooltip or empty object if preferred
              }
              
              // ... other Deck properties
            });
        } else {
            // When deck already exists, just update its layers and viewState
            // Apply throttled layer updates
            throttledUpdateLayers(layers);
            deck.setProps({
              viewState
            });
            updateDeckSize(); // Ensure the deck size is correct after updates
        }
    }
}

// Specific throttling for layer updates
const throttledUpdateLayers = throttle((layers) => {
    deck.setProps({ layers });
}, 250); // Adjust the interval as needed

function throttle(func, limit) {
    let lastFunc;
    let lastRan;
    return function() {
        const context = this;
        const args = arguments;
        if (!lastRan) {
            func.apply(context, args);
            lastRan = Date.now();
        } else {
            clearTimeout(lastFunc);
            lastFunc = setTimeout(function() {
                if ((Date.now() - lastRan) >= limit) {
                    func.apply(context, args);
                    lastRan = Date.now();
                }
            }, limit - (Date.now() - lastRan));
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
        unsubscribeViewState();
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