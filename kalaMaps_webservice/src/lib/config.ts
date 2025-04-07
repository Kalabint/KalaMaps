import { dev } from '$app/environment';

// Database configuration
export const dbConfig = {
    user: process.env.POSTGRES_USER,
    host: process.env.POSTGRES_HOST,
    database: process.env.POSTGRES_DB,
    password: process.env.POSTGRES_PASSWORD,
    port: parseInt(process.env.POSTGRES_PORT || '5432'),
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
} as const;

// Traccar API configuration
export const traccarConfig = {
    apiUrl: process.env.TRACCAR_API_URL,
    sessionCookie: process.env.TRACCAR_SESSION_COOKIE || 'JSESSIONID',
} as const;

// Server configuration
export const serverConfig = {
    port: parseInt(process.env.PORT || '3000'),
    env: process.env.NODE_ENV || 'development',
    isDev: dev,
} as const;

// Security configuration
export const securityConfig = {
    sessionSecret: process.env.SESSION_SECRET,
    cookieSecure: process.env.COOKIE_SECURE === 'true',
    cookieHttpOnly: process.env.COOKIE_HTTP_ONLY === 'true',
    cookieSameSite: process.env.COOKIE_SAME_SITE || 'strict',
} as const;

// Cache configuration
export const cacheConfig = {
    ttl: parseInt(process.env.CACHE_TTL || '60'),
    maxSize: parseInt(process.env.MAX_CACHE_SIZE || '1000'),
} as const;

// Logging configuration
export const logConfig = {
    level: process.env.LOG_LEVEL || 'info',
} as const;

// MVT configuration
export const mvtConfig = {
    extent: 4096,
    buffer: 256,
    clip: true,
} as const;

// H3 resolution mapping
export const h3ResolutionMap: Record<number, number> = {
    17: 11,
    15: 10,
    13: 9,
    11: 8,
    9: 7,
    7: 6,
    5: 5,
};

// Source table mapping based on zoom level
export const sourceTableMap: Record<number, string> = {
    19: 'tc_positions',
    18: 'kalaMaps_16m_64min',
    17: 'kalaMaps_32m_64min',
    16: 'kalaMaps_32m_64min',
    15: 'kalaMaps_32m_64min',
    14: 'kalaMaps_32m_64min',
    13: 'kalaMaps_64m_64min',
    12: 'kalaMaps_64m_64min',
    11: 'kalaMaps_128m_128min',
    10: 'kalaMaps_256m_128min',
    9: 'kalaMaps_512m_256min',
    8: 'kalaMaps_1024m_512min',
    7: 'kalaMaps_1024m_512min',
    6: 'kalaMaps_1024m_512min',
    5: 'kalaMaps_1024m_512min',
    4: 'kalaMaps_8192m_2048min',
    3: 'kalaMaps_8192m_2048min',
    2: 'kalaMaps_8192m_2048min',
    1: 'kalaMaps_8192m_2048min',
    0: 'kalaMaps_8192m_2048min',
}; 