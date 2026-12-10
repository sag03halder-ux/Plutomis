/**
 * The call-site flags, in a leaf module with no imports so a legacy function can check one without loading the gateway.
 * LLM_GATEWAY_<TASK>=true (case-insensitive, whitespace ignored) switches a migrated call site onto the gateway. Default off.
 */
export const gatewayFlagName = (taskId: string): string => `LLM_GATEWAY_${taskId.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

export const gatewayEnabled = (taskId: string, env: NodeJS.ProcessEnv = process.env): boolean => (env[gatewayFlagName(taskId)] ?? "").trim().toLowerCase() === "true";
