<script>
    import { onMount } from "svelte";
    import { Deck } from "@deck.gl/core";
    import { GeoJsonLayer, BitmapLayer } from "@deck.gl/layers";
    import {TileLayer} from '@deck.gl/geo-layers';
    import DeckGLMap from './DeckGL/DeckGLMap.svelte';
    import { viewStateStore } from './DeckGL/store.js';
    import BurgerMenu from './BurgerMenu.svelte';

</script>

<div class="App">
    <div class="top-bar">
        <BurgerMenu />
        KalaMaps
    </div>
    <div id="deck-gl-container" class="deckGLContainer">
        <DeckGLMap />
        <!-- Additional UI elements can be added here -->
      </div>

    <!-- Other UI elements here -->
</div>



<style>
body, html {
    margin: 0; /* Remove default margin */
    padding: 0; /* Remove default padding */
    overflow: hidden; /* Prevent scrollbars */
}

.App {
    margin: 0; /* Remove default margin */
    padding: 0; /* Remove default padding */
    overflow: hidden; /* Prevent scrollbars if content overflows */
}


/* Add top bar styles */
.top-bar {
    background-color: #333; /* Background color */
    color: white; /* Text color */
    padding: 5px 10px; /* Padding for content */
    font-size: 18px; /* Font size */
    position: absolute; /* Position it at the top */
    top: 0;
    left: 0;
    right: 0;
    z-index: 10; /* Ensure it's above other elements */
}

</style>
