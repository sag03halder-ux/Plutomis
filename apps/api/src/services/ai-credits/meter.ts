/**
 * AI usage hooks, Community edition.
 *
 * Plutomis Community has no AI credits: every AI call uses the AI provider key that the installation owner configured (see the README), and the
 * provider bills them directly. This module keeps the API that the features call (reserve, scope, meter) so the call sites stay unchanged, but it
 * never charges, never blocks and never stores anything.
 */

export type CreditsMode = "off";
export type Scope = { type: "org" | "user"; id: string };

export const EXHAUSTED_MESSAGE = "The AI provider refused the request. Check the AI key in your Plutomis configuration.";

export class AiCreditsExhaustedError extends Error {
    code = "ai_credits_exhausted";
    status = 402;
    statusCode = 402;
    constructor(message = EXHAUSTED_MESSAGE) {
        super(message);
        this.name = "AiCreditsExhaustedError";
    }
}

export const isCreditsExhausted = (err: unknown): err is AiCreditsExhaustedError => err instanceof AiCreditsExhaustedError || (err as any)?.code === "ai_credits_exhausted";

export interface MeterSpec {
    workspaceId: string;
    userId?: string | null;
    action: string;
    quantity?: number;
    idempotencyKey: string;
    entity?: { type: string; id: string } | null;
    group?: string | null;
    continuing?: boolean;
}

export interface ModelUsage {
    provider?: string | null;
    model?: string | null;
    tokensIn?: number;
    tokensOut?: number;
    audioSeconds?: number;
    latencyMs?: number;
    kind?: "chat" | "audio" | "embedding";
    ok?: boolean;
}

export interface Reservation {
    mode: CreditsMode | "skipped";
    blocked: boolean;
    credits: number;
    wouldBlock: boolean;
    remaining: number | null;
    idemKey: string;
    scope: Scope | null;
    refund: (reason?: string) => Promise<void>;
}

const skipped = (idemKey: string): Reservation => ({ mode: "skipped", blocked: false, credits: 0, wouldBlock: false, remaining: null, idemKey, scope: null, refund: async () => {} });

export async function reserveCredits(spec: MeterSpec, _opts: { log?: any; now?: Date } = {}): Promise<Reservation> {
    return skipped(spec.idempotencyKey);
}

export function reportModelUsage(_usage: ModelUsage): void {}

export async function withUsageScope<T>(_reservation: Reservation, _info: { workspaceId: string; action: string }, fn: () => Promise<T>): Promise<T> {
    return fn();
}

export async function gateModelCall(): Promise<void> {}

export function runOutsideCredits<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
}

export async function runWithDeferredCredits<T>(_spec: MeterSpec, fn: () => Promise<T>): Promise<T> {
    return fn();
}

export function deferCreditsForRoutes(_fastify: any, _resolve: (request: any) => Omit<MeterSpec, "workspaceId" | "idempotencyKey"> | null) {}

export interface MeterHandle {
    reservation: Reservation;
    fail: (reason?: string) => Promise<void>;
}

export async function withCredits<T>(spec: MeterSpec, fn: (h: MeterHandle) => Promise<T>, _opts: { log?: any } = {}): Promise<T> {
    const reservation = skipped(spec.idempotencyKey);
    return fn({ reservation, fail: async () => {} });
}

export async function recordUsage(_spec: Pick<MeterSpec, "workspaceId" | "action">, _reservation: Reservation, _usage: ModelUsage): Promise<void> {}

export async function firstExhaustedNotice(_workspaceId: string): Promise<boolean> {
    return false;
}

export async function surfaceExhaustedOnce(_workspaceId: string, _feature: string, _log?: any): Promise<void> {}

export function meteredLlm<F extends (req: any) => Promise<any>>(llm: F, _spec: MeterSpec, _opts: { log?: any; background?: boolean; feature?: string } = {}): F {
    return llm;
}
