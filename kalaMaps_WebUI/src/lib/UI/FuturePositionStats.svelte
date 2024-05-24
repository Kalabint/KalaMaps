<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { LiveData, followDevice } from "../store.js";
  import { get } from 'svelte/store';
  import { scaleLinear } from 'd3-scale';
  import { select } from 'd3-selection';
  import { axisBottom, axisLeft } from 'd3-axis';

  let apiData: any = null;
  let isFetching: boolean = false;
  let currentSpeed = 0; // Initialize current speed
  let liveDataUnsubscribe; // Store unsubscribe function

  // Fetch API data function
  async function fetchApiData(lat: number, lon: number, course: number) {
    if (isFetching) return;

    isFetching = true;
    try {
      const response = await fetch(`https://192.0.2.10:5000/api/query?lat=${lat}&lon=${lon}&course=${course}`);
      if (response.ok) {
        apiData = await response.json();
        renderBoxplot(apiData, currentSpeed); // Update plot with API data
      } else {
        console.error('Error fetching API data:', response.status);
      }
    } catch (error) {
      console.error('Error fetching API data:', error);
    } finally {
      setTimeout(() => {
        isFetching = false;
        updateApiData(); // Trigger the next request after 2 seconds
      }, 2000); // 2000 ms delay
    }
  }

  // Function to update API data
  function updateApiData() {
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
    const boxplotElement = document.getElementById('boxplot');
    if (boxplotElement) {
      boxplotElement.innerHTML = '';
    }
  }

  // Function to render the boxplot
  function renderBoxplot(data, speed) {
    if (!data) return;
    const width = 300;
    const height = 90;
    const margin = { top: 5, right: 5, bottom: 5, left: 5 };

    // Adjust the bounds to include the current speed if it's outside the existing range
    const minSpeed = Math.min(data.min, speed);
    const maxSpeed = Math.max(data.max, speed);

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

    svg.append('g')
      .attr('transform', `translate(0,${height - margin.bottom})`)
      .call(axisBottom(x));

    svg.append('g')
      .attr('transform', `translate(${margin.left},0)`)
      .call(axisLeft(y).ticks(0));

    // Boxplot elements
    const boxHeight = 30;
    const centerY = y(0.5);

    // Box
    svg.append('rect')
      .attr('x', x(data['25th_percentile']))
      .attr('y', centerY - boxHeight / 2)
      .attr('width', x(data['75th_percentile']) - x(data['25th_percentile']))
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
      .attr('x1', x(data.min))
      .attr('x2', x(data['25th_percentile']))
      .attr('y1', centerY)
      .attr('y2', centerY)
      .attr('stroke', 'black')
      .attr('stroke-width', 2);

    svg.append('line')
      .attr('x1', x(data['75th_percentile']))
      .attr('x2', x(data.max))
      .attr('y1', centerY)
      .attr('y2', centerY)
      .attr('stroke', 'black')
      .attr('stroke-width', 2);

    // Whisker caps
    svg.append('line')
      .attr('x1', x(data.min))
      .attr('x2', x(data.min))
      .attr('y1', centerY - boxHeight / 4)
      .attr('y2', centerY + boxHeight / 4)
      .attr('stroke', 'black')
      .attr('stroke-width', 2);

    svg.append('line')
      .attr('x1', x(data.max))
      .attr('x2', x(data.max))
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
      .text(data.num_points > 20000 ? "Points: too many" : `Points: ${data.num_points.toFixed(0)}`);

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
    updateApiData();
    
    liveDataUnsubscribe = LiveData.subscribe(() => {
      updatePlotWithLiveData();
    });
  });

  onDestroy(() => {
    if (liveDataUnsubscribe) {
      liveDataUnsubscribe();
    }
  });

  $: if (!$followDevice) {
    cleanupBoxplot();
    apiData = null;
    currentSpeed = 0;
  }

  $: $followDevice && $LiveData, updateApiData();
</script>

{#if apiData}
  <div class="api-data">
    <svg id="boxplot"></svg>
  </div>
{/if}

<style>
  .api-data {
    position: absolute;
    top: 2px;
    right: 2px;
    background: #fff;
    border-radius: 8px;
    box-shadow: 0 2px 10px rgba(0,0,0,0.2);
    padding: 5px;
    min-width: 300px;
    min-height: 110px;
    max-width: 300px;
    max-height: 200px;
    overflow-y: auto;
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
</style>
