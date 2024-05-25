<script lang="ts">
    import { onMount, onDestroy } from "svelte";
    import { Deck } from "@deck.gl/core";
    import { GeoJsonLayer, BitmapLayer, ScatterplotLayer, IconLayer, PathLayer } from "@deck.gl/layers";
    import { TileLayer, MVTLayer } from '@deck.gl/geo-layers';
    import maplibregl from 'maplibre-gl';
    import { kalaMapsLayerConfig, kalaMapLayerSettings, scatterplot_data, iconLayer_data, viewStateStore, routeLayerData, routePoints } from './kalaMapsConfig.js';
    import { get } from 'svelte/store';
    import { processData } from "../script/dataProcessing.js";
    import { LiveData, selectedDeviceIDs, authorizedNetwork } from "../store.js";
    import { handleMapClick } from '../script/osrm_router.js';
    
    let deck = null;
    let deckGLContainer = null;
    let map = null;
    
    $: if ($LiveData) {
      processData();
      render();
    }
    
    let viewState;
    const unsubscribeViewState = viewStateStore.subscribe(value => {
      viewState = value;
      if (deck) {
        deck.setProps({ viewState });
      }
      if (map) {
        map.jumpTo({
          center: [value.longitude, value.latitude],
          zoom: value.zoom,
          bearing: value.bearing,
          pitch: value.pitch
        });
      }
    });
    
    $: {
      if ($kalaMapLayerSettings && deck) {
        const layers = createLayers(); 
        if (deck) {
          deck.setProps({ layers });
        }
      }
    };
    
    const tileToBBOX = (x, y, z) => {
      const n = Math.pow(2, z);
      const lon1 = x / n * 360.0 - 180.0;
      const lat1 = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180.0 / Math.PI;
      const lon2 = (x + 1) / n * 360.0 - 180.0;
      const lat2 = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 1) / n))) * 180.0 / Math.PI;
      return [lon1, lat2, lon2, lat1].join(',');
    };
    
    const fetchWMSTile = (x, y, z, kmlayerConfig) => {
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
        ...(kmlayerConfig.WMS.TimeRange_Config.Current_TimeRange && { time: kmlayerConfig.WMS.TimeRange_Config.Current_TimeRange }),
        ...(kmlayerConfig.WMS.dim_speed && { dim_speed: kmlayerConfig.WMS.dim_speed })
      };
    
      const wmsUrl = `${baseUrl}?${new URLSearchParams(params).toString()}`;
      return wmsUrl;
    };
    
    function createLayers() {
      const settings = get(kalaMapLayerSettings);
      let layers = {};
    
      if (settings) {
        Object.entries(settings.GEOSERVER).forEach(([ConfigLayerKey, cfgContent]) => {
          const kmlayerConfig = cfgContent;
          layers[ConfigLayerKey] = new TileLayer({
            id: kmlayerConfig.deckgl.id,
            getTileData: ({ index: { x, y, z } }) => {
              if (kmlayerConfig.layerToggle) {
                const GeoServerlayerName = kalaMapsLayerConfig.find(c => z >= c.minZoom && z <= c.maxZoom);
                kmlayerConfig.WMS.layers = GeoServerlayerName.layerName;
              }
              if (get(authorizedNetwork)) {
                if (z >= kmlayerConfig.minVisibleZoom && z <= kmlayerConfig.maxVisibleZoom) {
                  return fetchWMSTile(x, y, z, kmlayerConfig);
                }
              }
              return null;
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
    
  
      const routeDataLayers = get(routeLayerData);
    if (routeDataLayers.length) {
      routeDataLayers.forEach(layerConfig => {
        layers[layerConfig.id] = new PathLayer(layerConfig);
      });
    }
  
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
  
    const ICON_MAPPING = {
      marker: { x: 0, y: 0, width: 128, height: 128, mask: true, anchorY: 128 }
    };
    const dgl_lastPositions_data = get(iconLayer_data);
    layers['LastLocationLayer'] = new IconLayer({
      id: 'Last_Location-layer',
      data: dgl_lastPositions_data,
      pickable: true,
      iconAtlas: 'https://raw.githubusercontent.com/visgl/deck.gl-data/master/website/icon-atlas.png',
      iconMapping: ICON_MAPPING,
      getIcon: d => 'marker',
      sizeUnits: 'meters',
      sizeScale: 15,
      sizeMinPixels: 30,
      sizeMaxPixels: 75,
      getPosition: d => d.coordinates,
      getSize: d => d.size,
      getColor: d => d.color
    });
  
    return Object.values(layers);
  }
  
  onMount(() => {
    render();
  });
  
  function render() {
    if (deckGLContainer) {
      if (!map) {
        map = new maplibregl.Map({
          container: deckGLContainer,
          style: 'https://api.maptiler.com/maps/openstreetmap/style.json?key=YOUR_MAPTILER_KEY',
          center: [viewState.longitude, viewState.latitude],
          zoom: viewState.zoom,
          pitch: viewState.pitch,
          bearing: viewState.bearing,
          attributionControl: false,
          dragPan: {
             linearity:0.8, // Adjust linearity for inertia effect (default is 0.3)
             deceleration: 0.002 // Adjust deceleration (default is 0.01)
           },
           dragRotate: {
             linearity: 0.0, // Adjust linearity for inertia effect (default is 0.3)
             deceleration: 0.005 // Adjust deceleration (default is 0.01)
           },
           scrollZoom: {
             linearity: 0.0, // Adjust linearity for inertia effect (default is 0.3)
             deceleration: 0.005 // Adjust deceleration (default is 0.01)
           }
        });
        map.addControl(new maplibregl.AttributionControl(), 'bottom-left');
  
        map.on('load', () => {
          const layers = createLayers();
  
          deck = new Deck({
            onClick: handleMapClick,
            canvas: 'deck-canvas',
            width: window.innerWidth,
            height: window.innerHeight,
            depthTest: false,
            maxPitch: 120,
            initialViewState: viewState,
            controller: { inertia: 250, touchRotate: false },
            onViewStateChange: ({ viewState }) => {
              viewStateStore.set(viewState);
            },
            layers,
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
              return null;
            }
          });
  
          map.addLayer(new maplibregl.CustomLayer({
            id: 'deckgl-layer',
            renderingMode: '3d',
            onAdd: () => {},
            render: () => { deck.redraw(); }
          }));
        });
      } else {
        const layers = createLayers();
        if (deck) {
          throttledUpdateLayers(layers);
          deck.setProps({ viewState });
          updateDeckSize();
        }
      }
    }
  }
  
  const throttledUpdateLayers = throttle((layers) => {
    if (deck) {
      deck.setProps({ layers });
      const canvas = document.getElementById('deck-canvas');
      if (canvas) {
        canvas.style.zIndex = '100';
      }
    }
  }, 250);
  
  function throttle(func, limit) {
    let lastFunc;
    let lastRan;
    return function () {
      const context = this;
      const args = arguments;
      if (!lastRan) {
        func.apply(context, args);
        lastRan = Date.now();
      } else {
        clearTimeout(lastFunc);
        lastFunc = setTimeout(function () {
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
    window.removeEventListener('resize', updateDeckSize);
  });
  
  $: if (deck) {
    deck.setProps({ viewState });
  }
  </script>
  
  <div bind:this={deckGLContainer} class="deck-gl-container">
    <canvas id="deck-canvas"></canvas>
  </div>
  
  <style>
    .deck-gl-container {
      width: 100vw;
      height: 100vh;
      position: relative;
    }
  
    .deck-canvas {
      width: 100vw;
      height: 100vh;
      position: absolute;
      z-index: 10000000 !important; /* Ensure this is higher and override with !important */
    }
  </style>