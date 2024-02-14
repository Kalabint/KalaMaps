<script>
    import { createEventDispatcher } from 'svelte';
  
    const dispatch = createEventDispatcher();
  
    // Function to call when the video ends
    function onVideoEnd() {
      dispatch('videoEnded');
    }
  </script>
  
  <style>
    .video-overlay {
      position: fixed; /* Use fixed to cover the entire screen regardless of scrolling */
      top: 0;
      left: 0;
      width: 100vw;
      height: 100vh;
      object-fit: cover; /* Ensure the video covers the full viewport */
      z-index: 2; /* Higher than other content, adjust as necessary */
    }
  </style>
  
  <video
    class="video-overlay"
    autoplay
    on:ended={onVideoEnd}
    src="/LiveMap/alm/Loading.m4v"
    muted
  >
    Your browser does not support the video tag.
  </video>
  