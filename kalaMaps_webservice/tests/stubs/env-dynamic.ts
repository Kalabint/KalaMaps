// Test stand-in for $env/dynamic/private and $env/dynamic/public.
// Reads from process.env so individual tests can set what they need.
export const env: Record<string, string | undefined> = process.env;
