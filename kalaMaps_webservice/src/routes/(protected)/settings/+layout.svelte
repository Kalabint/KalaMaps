<script lang="ts">
    import { page } from '$app/stores';

    const settingsNavItems = [
        { href: '/settings/map', label: 'Map Settings', icon: '🗺️' },
        { href: '/settings/appearance', label: 'Appearance', icon: '🎨' }
    ];

    function isActive(href: string): boolean {
        return $page.url.pathname === href;
    }
</script>

<div class="settings-layout">
    <aside class="settings-sidebar">
        <h2>Settings</h2>
        <nav>
            {#each settingsNavItems as { href, label, icon }}
                <a {href} class:active={isActive(href)}>
                    <span class="icon">{icon}</span>
                    <span class="label">{label}</span>
                </a>
            {/each}
        </nav>
    </aside>

    <div class="settings-content">
        <slot />
    </div>
</div>

<style>
    .settings-layout {
        display: flex;
        height: 100%;
        background-color: #f5f5f5;
    }

    .settings-sidebar {
        width: 250px;
        background-color: white;
        border-right: 1px solid #e0e0e0;
        padding: 1.5rem 1rem;
    }

    .settings-sidebar h2 {
        font-size: 1.25rem;
        font-weight: 600;
        margin: 0 0 1.5rem 0;
        padding: 0 0.5rem;
        color: #1a1a1a;
    }

    .settings-sidebar nav {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
    }

    .settings-sidebar a {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.75rem;
        color: #666;
        text-decoration: none;
        border-radius: 0.375rem;
        transition: all 0.2s;
    }

    .settings-sidebar a:hover {
        background-color: #f5f5f5;
        color: #1a1a1a;
    }

    .settings-sidebar a.active {
        background-color: #f0f0f0;
        color: #1a1a1a;
        font-weight: 500;
    }

    .settings-content {
        flex: 1;
        padding: 2rem;
        overflow-y: auto;
    }
</style> 