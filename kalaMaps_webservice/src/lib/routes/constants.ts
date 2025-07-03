/**
 * Application route constants and type definitions.
 *
 * Centralized list of public routes to keep hooks and other modules DRY.
 * Add new public routes here (and only here) to ensure they are recognised
 * throughout the application.
 */

/**
 * Union type of all public route paths in the application.
 */
export type PublicRoutePath =
  | '/' // Root/Login page
  | '/auth/login'
  | '/auth/logout'
  | '/api/session'
  | '/api/health'
  | '/terms'
  | '/privacy';

/**
 * Object containing all public route paths with descriptive keys.
 * Using `as const` ensures type safety and autocompletion.
 */
export const PUBLIC_ROUTES = {
  // Authentication
  ROOT: '/' as const,
  LOGIN: '/auth/login' as const,
  LOGOUT: '/auth/logout' as const,

  // API Endpoints
  API_SESSION: '/api/session' as const,
  API_HEALTH: '/api/health' as const,

  // Public Pages
  TERMS: '/terms' as const,
  PRIVACY: '/privacy' as const
} as const;

/**
 * Type guard to check if a path is a public route.
 * @param path - The path to check
 * @returns True if the path is a public route
 */
export function isPublicRoute(path: string): path is PublicRoutePath {
  return (Object.values(PUBLIC_ROUTES) as string[]).includes(path);
}

/**
 * Type-safe array containing all public route paths.
 */
export const PUBLIC_ROUTE_PATHS = Object.values(PUBLIC_ROUTES) as PublicRoutePath[];

// Re-export as default for backward compatibility
const constants = {
  PUBLIC_ROUTES,
  isPublicRoute,
  PUBLIC_ROUTE_PATHS
} as const;

export default constants;
