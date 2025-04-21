<script lang="ts">
  import { page } from '$app/stores';
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { openTRCWebSocket } from '$lib/live/traccar_ws';
  
  /** @type {import('./$types').LayoutData} */
  export let data;

  const navItems = [
    { href: '/map', label: 'Map', icon: '🗺️' },
    { href: '/dashboard', label: 'Dashboard', icon: '📊' },
    { href: '/settings', label: 'Settings', icon: '⚙️' }
  ];

  function isActive(href: string): boolean {
    return $page.url.pathname.startsWith(href);
  }

  function getHrefWithParams(baseHref: string): string {
    // If we're already on the same base path, keep all params
    if ($page.url.pathname.startsWith(baseHref)) {
      return $page.url.toString();
    }
    // If going to map, preserve view state params
    if (baseHref === '/map') {
      const currentParams = $page.url.searchParams;
      const url = new URL(baseHref, window.location.origin);
      ['lon', 'lat', 'zoom', 'pitch', 'bearing'].forEach(param => {
        if (currentParams.has(param)) {
          url.searchParams.set(param, currentParams.get(param)!);
        }
      });
      return url.toString();
    }
    return baseHref;
  }

  async function handleLogout() {
    try {
      const response = await fetch('/auth/logout', {
        method: 'POST',
        credentials: 'include'
      });
      
      if (response.ok) {
        await goto('/login');
      }
    } catch (error) {
      console.error('Logout failed:', error);
    }
  }

  // Initialize WebSocket connection when layout mounts
  onMount(() => {
    openTRCWebSocket();
  });
</script>

<div class="layout">
  <nav class="top-nav">
    <div class="brand">
      <a href={getHrefWithParams('/map')}>KalaMaps</a>
    </div>
    <div class="nav-items">
      {#each navItems as { href, label, icon }}
        <a href={getHrefWithParams(href)} class:active={isActive(href)}>
          <span class="icon">{icon}</span>
          <span class="label">{label}</span>
        </a>
      {/each}
    </div>
    <div class="user-menu">
      <span class="user-info">
        {data.user?.name ?? 'User'}
      </span>
      <button class="logout-btn" on:click={handleLogout}>
        Logout
      </button>
    </div>
  </nav>
  
  <main>
    <slot />
  </main>
</div>

<style>
  .layout {
    display: flex;
    flex-direction: column;
    height: 100vh;
  }
  
  .top-nav {
    display: flex;
    align-items: center;
    padding: 0.5rem 1rem;
    background-color: #1a1a1a;
    color: white;
    height: 3rem;
  }
  
  .brand {
    font-size: 1.25rem;
    font-weight: bold;
    margin-right: 2rem;
  }
  
  .brand a {
    color: white;
    text-decoration: none;
  }
  
  .nav-items {
    display: flex;
    gap: 1rem;
    flex: 1;
  }
  
  .nav-items a {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    color: #a0a0a0;
    text-decoration: none;
    padding: 0.5rem 1rem;
    border-radius: 0.25rem;
    transition: all 0.2s;
  }
  
  .nav-items a:hover {
    color: white;
    background-color: rgba(255, 255, 255, 0.1);
  }
  
  .nav-items a.active {
    color: white;
    background-color: rgba(255, 255, 255, 0.15);
  }
  
  .user-menu {
    display: flex;
    align-items: center;
    gap: 1rem;
  }
  
  .user-info {
    color: #a0a0a0;
  }
  
  .logout-btn {
    background: none;
    border: 1px solid #a0a0a0;
    color: #a0a0a0;
    padding: 0.25rem 0.75rem;
    border-radius: 0.25rem;
    cursor: pointer;
    transition: all 0.2s;
  }
  
  .logout-btn:hover {
    border-color: white;
    color: white;
    background-color: rgba(255, 255, 255, 0.1);
  }
  
  main {
    flex: 1;
    overflow: hidden;
    position: relative;
  }

  .page-container {
    width: 100%;
    overflow: hidden;
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    right: 0;
  }
</style> 