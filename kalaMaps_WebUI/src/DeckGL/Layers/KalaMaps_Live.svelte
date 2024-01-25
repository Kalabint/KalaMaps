<script>
  import { TileLayer } from "@deck.gl/geo-layers";
  import { BitmapLayer } from "@deck.gl/layers"; // Import BitmapLayer
  import { fetchWMSTile, kalaMapsConfig } from './utils';

  export function createKalaMapsLiveLayer() {
    // kalaMaps Layer
    return new TileLayer({
      id: 'kalaMapsLayer_Live',
      getTileData: ({ index: { x, y, z } }) => {
        console.log(z);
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
  }
</script>
