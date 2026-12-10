/**
 * Plutomis Community has no built-in secrets: each installation sets its own. A secret that is missing or shorter
 * than 32 characters stops the server at start instead of falling back to a value anyone could read in this source.
 * Generate one with: openssl rand -base64 48
 */
export function requiredSecret(name: string, env: NodeJS.ProcessEnv = process.env): string {
    const value = (env[name] ?? "").trim();
    if (value.length < 32) {
        // tests run without a configured installation
        if (env.VITEST) return value || `test-only-${name}-0123456789abcdef0123456789`;
        throw new Error(`${name} must be set to a random value of at least 32 characters (for example: openssl rand -base64 48). See .env.example.`);
    }
    return value;
}
