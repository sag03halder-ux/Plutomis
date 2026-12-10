/**
 * API Layer - Barrel Export
 *
 * Central export point for all typed API clients.
 * Also re-exports auth, brand, and team APIs from parent lib directory.
 */

// ============ API CLIENTS ============
export * from "./campaigns-api";
export * from "./leads-api";
export * from "./conversations-api";
export * from "./accounts-api";
export * from "./templates-api";
export * from "./feed-api";
export * from "./dashboard-api";
export * from "./sop-api";

// ============ RE-EXPORT FROM PARENT LIB ============
// Re-export auth, brand, and team APIs for convenience
export { authApi } from "../auth-api";
export { brandApi } from "../brand-api";
export { teamApi } from "../team-api";

// Re-export the API URL constant for use in other modules
export { API_URL } from "../auth-api";
