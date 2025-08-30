<script lang="ts">
    import { onDestroy, onMount } from 'svelte';
	console.log('FuturePositionStats.svelte script executing');
    import { browser } from '$app/environment';
    import { followDevice, LiveData } from '$lib/stores/shared';
    import { get } from 'svelte/store';
    import { scaleLinear } from 'd3-scale';
	import { select } from 'd3-selection';
	import { axisBottom, axisLeft } from 'd3-axis';
    import { futurePositionStatsConfig } from '$lib/publicConfig';
    import { isMobile } from '$lib/stores/ui';
    let isTransparent = false;
    let isVisible = true; // Used to hide the component on double-click

    function toggleTransparency() {
        isTransparent = !isTransparent;
    }

    function hideComponent() {
        isVisible = false;
    }
    console.log('[FuturePositionStats] FuturePositionStats.svelte script executing');

    let apiData: any = null;
    let isFetching: boolean = false;
    let currentSpeed = 0; // Initialize current speed
    let lastPlotUpdate = 0;

    // Fetch API data function
    async function fetchApiData(lat: number, lon: number, course: number) {
		console.log(`[FuturePositionStats] fetchApiData called. followDevice=${$followDevice}, isFetching=${isFetching}`);
      if (isFetching) return;
  
      isFetching = true;
		console.log(`[FuturePositionStats] updateApiData START for deviceId: ${$followDevice}`);
      try {
        const url = `/api/fuposta?lat=${lat}&lon=${lon}` + (course !== null && course !== undefined ? `&course=${course}` : '');
        const response = await fetch(url);
        if (response.ok) {
          console.log('[FuturePositionStats] Fetch successful, received data:', response);
			apiData = await response.json();
			console.log('[FuturePositionStats] Fetch successful, received data:', apiData);
          renderBoxplot(apiData, currentSpeed); // Update plot with API data
        } else {
          console.error('Error fetching API data:', response.status);
        }
      } catch (error) {
        console.error('[FuturePositionStats] Error fetching FuPoSta data:', error);
      } finally {
        isFetching = false;
        console.log(`[FuturePositionStats] updateApiData END, scheduling next poll in ${futurePositionStatsConfig.plotUpdateThrottleMs}ms`);
        setTimeout(updateApiData, futurePositionStatsConfig.plotUpdateThrottleMs); // Trigger the next request after the throttle period
      }
    }
  
    // Function to update API data
    function updateApiData() {
		console.log(`[FuturePositionStats] updateApiData called. followDevice=${$followDevice}, isFetching=${isFetching}`);
      const liveData = get(LiveData);
      const followDeviceId = get(followDevice);
      const latestPosition = Object.values(liveData.positions || {}).find(pos => pos.deviceId === followDeviceId);
  
      if (!latestPosition) return;
  
      const { latitude: lat, longitude: lon, course, speed } = latestPosition || {};
      if (lat === undefined || lon === undefined || course === undefined || speed === undefined) {
        console.error('Incomplete position data:', latestPosition);
        return;
      }
  
      currentSpeed = speed * 1.852; // Convert knots to km/h
      fetchApiData(lat, lon, course);
    }
  
    // Function to update plot with LiveData updates
    function updatePlotWithLiveData() {
      // Throttle redraws to once per configured interval
      const now = Date.now();
      if (now - lastPlotUpdate < futurePositionStatsConfig.plotUpdateThrottleMs) {
        return;
      }
      lastPlotUpdate = now;

      const liveData = get(LiveData);
      const followDeviceId = get(followDevice);
      const latestPosition = Object.values(liveData.positions || {}).find(pos => pos.deviceId === followDeviceId);
      
  
      if (!latestPosition) return;
  
      const { speed } = latestPosition || {};
      if (speed === undefined) {
        console.error('Speed data is undefined');
        return;
      }
  
      currentSpeed = speed * 1.852; // Convert knots to km/h
      renderBoxplot(apiData, currentSpeed); // Update plot with LiveData speed
    }
  
    // Function to cleanup the boxplot
    function cleanupBoxplot() {
      if (!browser) return;
      const boxplotElement = document.getElementById('boxplot');
      if (boxplotElement) {
        boxplotElement.innerHTML = '';
      }
    }
  
  // Function to render the boxplot
  function renderBoxplot(data, speed) {
		console.time('renderBoxplot');
		console.log('[FuturePositionStats] renderBoxplot CALLED with data:', data);
    if (!data) return;
    const width = 300;
    const height = 90;
    const margin = { top: 5, right: 5, bottom: 5, left: 5 };
  
    // Adjust the bounds to include the current speed if it's outside the existing range
      const minSpeed = Math.min(data.min_speed, speed);
      const maxSpeed = Math.max(data.max_speed, speed);
  
    const x = scaleLinear()
      .domain([minSpeed, maxSpeed])
      .range([margin.left, width - margin.right]);
  
    const y = scaleLinear()
      .domain([0, 1])
      .range([height - margin.bottom, margin.top]);
  
    const svg = select('#boxplot')
      .attr('viewBox', `0 0 ${width} ${height}`)
      .style('max-width', '100%')
      .style('height', 'auto')
      .style('overflow', 'visible');
  
    svg.selectAll('*').remove(); // Clear previous content
  
    const xAxis = svg.append('g')
      .attr('transform', `translate(0,${height - margin.bottom})`)
      .call(axisBottom(x).ticks(5));

    // Style the axis elements for better visibility
    xAxis.selectAll('path')
      .style('stroke', 'black');

    xAxis.selectAll('line')
      .style('stroke', 'black');

    xAxis.selectAll('text')
      .style('fill', 'black');
  
    // Boxplot elements
    const boxHeight = 30;
    const centerY = y(0.5);
  
    // Box
    svg.append('rect')
      .attr('x', x(data['25th_percentile']))
      .attr('y', centerY - boxHeight / 2)
      .attr('width', Math.max(0, x(data['75th_percentile']) - x(data['25th_percentile'])))
      .attr('height', boxHeight)
      .attr('fill', 'lightgray')
      .attr('stroke', 'black');
  
    // Median line
    svg.append('line')
      .attr('x1', x(data.average))
      .attr('x2', x(data.average))
      .attr('y1', centerY - boxHeight / 2)
      .attr('y2', centerY + boxHeight / 2)
      .attr('stroke', 'black')
      .attr('stroke-width', 2);
  
    // Whiskers
    svg.append('line')
      .attr('x1', x(data.min_speed))
      .attr('x2', x(data['25th_percentile']))
      .attr('y1', centerY)
      .attr('y2', centerY)
      .attr('stroke', 'black')
      .attr('stroke-width', 2);
  
    svg.append('line')
      .attr('x1', x(data['75th_percentile']))
      .attr('x2', x(data.max_speed))
      .attr('y1', centerY)
      .attr('y2', centerY)
      .attr('stroke', 'black')
      .attr('stroke-width', 2);
  
    // Whisker caps
    svg.append('line')
      .attr('x1', x(data.min_speed))
      .attr('x2', x(data.min_speed))
      .attr('y1', centerY - boxHeight / 4)
      .attr('y2', centerY + boxHeight / 4)
      .attr('stroke', 'black')
      .attr('stroke-width', 2);
  
    svg.append('line')
      .attr('x1', x(data.max_speed))
      .attr('x2', x(data.max_speed))
      .attr('y1', centerY - boxHeight / 4)
      .attr('y2', centerY + boxHeight / 4)
      .attr('stroke', 'black')
      .attr('stroke-width', 2);
  
    // Draw the dynamic bar for current speed
    svg.append('line')
      .attr('x1', x(speed))
      .attr('x2', x(speed))
      .attr('y1', centerY - boxHeight)
      .attr('y2', centerY + boxHeight)
      .attr('stroke', 'red')
      .attr('stroke-width', 2);
  
    // Add text for Points used
    svg.append('text')
      .attr('x', width - margin.right)
      .attr('y', margin.top)
      .attr('text-anchor', 'end')
      .style('font-size', '12px')
      .style('fill', 'black')
      .text(data.num_points > 200000 ? "Points: too many" : `Points: ${data.num_points.toFixed(0)}`);
  
    // Add text for skewness
    svg.append('text')
        .attr('x', width - margin.right)
        .attr('y', margin.top + 15)
        .attr('text-anchor', 'end')
        .style('font-size', '12px')
        .style('fill', 'black')
        .text(`Skewness: ${data.skewness.toFixed(5)}`);
  }
  
    onMount(() => {
		console.log('[FuturePositionStats] Component Mounted');
      updateApiData();
      
      const unsubscribe = LiveData.subscribe(() => {
        updatePlotWithLiveData();
      });
      
      // Return a cleanup function; Svelte will call it automatically on destroy
      return () => unsubscribe();
    });
  
    $: if ($followDevice) {
      // When a new device is followed, reset visibility and trigger an immediate data update.
      isVisible = true;
      updateApiData();
    } else {
      // When unfollowed, clean up the component state.
      cleanupBoxplot();
      apiData = null;
      currentSpeed = 0;
    }
  
    /*
     * Removed reactive statement that triggered updateApiData on every LiveData
     * change. Fetching is already handled by the internal polling logic, and
     * invoking it for every websocket tick caused unnecessary network traffic
     * and heavy CPU usage, slowing other live-update features such as the
     * device follower.
     */
  </script>
  
  {#if $followDevice && apiData && isVisible}
    <div class="api-data" class:transparent={isTransparent} class:mobile={$isMobile} on:click={toggleTransparency} on:dblclick|stopPropagation={hideComponent}>
      <svg id="boxplot"></svg>
    </div>
  {/if}
  
  <style>
    .api-data {
      position: absolute;
      top: 30px;
      right: 60px;
      background: #fff;
      border-radius: 8px;
      box-shadow: 0 2px 10px rgba(0,0,0,0.2);
      padding: 5px;
      min-width: 300px;
      min-height: 110px;
      max-width: 300px;
      max-height: 200px;
      overflow-y: auto;
      z-index: 100;
    }
  
    .api-data h3 {
      margin-bottom: 10px;
    }
  
    .api-data pre {
      background: #f8f8f8;
      padding: 10px;
      border-radius: 4px;
      overflow-x: auto;
    }
  
    svg {
      display: block;
      margin: 5px auto;
    }

    .mobile {
      top: 80px;
    }

    .transparent {
        background: rgba(255, 255, 255, 0.5);
        box-shadow: none;
    }
  </style>