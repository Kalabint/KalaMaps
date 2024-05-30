import { get } from 'svelte/store';
import { viewStateStore } from '../DeckGL/kalaMapsConfig.js';

let lastViewState = {
  longitude: 0,
  latitude: 0,
  zoom: 0,
  pitch: 0,
  bearing: 0
};

function hasSignificantChange(newState, oldState) {
  const thresholds = {
    longitude: 0.0001,
    latitude: 0.0001,
    zoom: 0.5,
    pitch: 1,
    bearing: 1
  };

  for (const key in thresholds) {
    const newValue = newState[key];
    const oldValue = oldState[key];
    if (Math.abs(newValue - oldValue) > thresholds[key]) {
      return true;
    }
  }
  return false;
}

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
  };
}

const throttledUpdateURL = throttle((viewState) => {
  if (hasSignificantChange(viewState, lastViewState)) {
    lastViewState = { ...viewState };
    const { longitude, latitude, zoom, pitch, bearing } = viewState;
    const params = new URLSearchParams({
      longitude,
      latitude,
      zoom,
      pitch,
      bearing
    });
    history.replaceState(null, '', `?${params.toString()}`);
  }
}, 10000); // Adjust the throttling limit as needed

function updateURL(viewState) {
  throttledUpdateURL(viewState);
}

// Helper function to get initial viewState from URL
function getInitialViewStateFromURL() {
  const params = new URLSearchParams(window.location.search);
  const longitude = parseFloat(params.get('longitude'));
  const latitude = parseFloat(params.get('latitude'));
  const zoom = parseFloat(params.get('zoom'));
  const pitch = parseFloat(params.get('pitch'));
  const bearing = parseFloat(params.get('bearing'));

  let viewState = {};
  if (!isNaN(longitude)) viewState.longitude = longitude;
  if (!isNaN(latitude)) viewState.latitude = latitude;
  if (!isNaN(zoom)) viewState.zoom = zoom;
  if (!isNaN(pitch)) viewState.pitch = pitch;
  if (!isNaN(bearing)) viewState.bearing = bearing;

  return viewState;
}

// Subscribe to viewStateStore and update URL
export function initializeViewStateSubscription() {
  viewStateStore.subscribe(viewState => {
    updateURL(viewState);
    if (Object.keys(lastViewState).length === 0) {
      lastViewState = { ...viewState }; // Initialize lastViewState on first run
    }
  });
}

export { updateURL, throttle, hasSignificantChange, getInitialViewStateFromURL };
