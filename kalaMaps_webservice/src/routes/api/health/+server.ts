import type { RequestHandler } from '@sveltejs/kit';

const processStart = Date.now();

export const GET: RequestHandler = async () => {
    const now = Date.now();
    const uptimeSeconds = (now - processStart) / 1000;
    const mem = process.memoryUsage();

    const metrics = [
        `# HELP app_uptime_seconds Seconds the Node.js process has been running`,
        `# TYPE app_uptime_seconds gauge`,
        `app_uptime_seconds ${uptimeSeconds.toFixed(0)}`,
        `# HELP process_rss_bytes Resident set size in bytes`,
        `# TYPE process_rss_bytes gauge`,
        `process_rss_bytes ${mem.rss}`,
        `# HELP process_heap_total_bytes V8 heap total in bytes`,
        `# TYPE process_heap_total_bytes gauge`,
        `process_heap_total_bytes ${mem.heapTotal}`,
        `# HELP process_heap_used_bytes V8 heap used in bytes`,
        `# TYPE process_heap_used_bytes gauge`,
        `process_heap_used_bytes ${mem.heapUsed}`,
        `# HELP process_external_bytes V8 external memory in bytes`,
        `# TYPE process_external_bytes gauge`,
        `process_external_bytes ${mem.external}`,
        `# HELP node_version_info Node.js version info`,
        `# TYPE node_version_info gauge`,
        `node_version_info{version="Your guess is as good as mine"}`
    ].join('\n');

    return new Response(metrics, {
        headers: {
            'Content-Type': 'text/plain; version=0.0.4',
            'Cache-Control': 'no-cache'
        }
    });
};

// This bypasses SvelteKit's normal routing
export const config = {
    isr: {
        expiration: false
    }
};