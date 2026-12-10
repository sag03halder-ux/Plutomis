/**
 * Seat hook slots (docs/org-subscriptions.md Amendment A). The org and invitation code (API-1) calls these; the seat assignment
 * service (API-2, services/seat-assignments.service.ts) registers the real implementations at startup with `setSeatHooks`.
 * Defaults are no-ops, so the org routes work and are testable without the seat service, and a seat problem never breaks a
 * sign-in, an invitation accept or a member removal: every call goes through `safely`, which logs and falls back.
 */

export interface SeatHooks {
    /** An invitation was accepted: assign a seat when the invitation asked for one and one is free. */
    onMemberAccepted(input: { orgId: string; userId: string; assignSeat: boolean }): Promise<void>;
    /** A member left or was removed: free their seat. Their accounts and data stay. */
    onMemberRemoved(input: { orgId: string; userId: string }): Promise<void>;
    /** Seats held by pending invitations that asked for one. */
    reservedSeats(orgId: string): Promise<number>;
    /** True when at least one seat can still be assigned (purchased minus assigned minus reserved). */
    checkSeatAvailable(orgId: string): Promise<boolean>;
    /** Whether the person holds a seat (shown in the people table). */
    seatFor(orgId: string, userId: string): Promise<boolean>;
}

const noop: SeatHooks = {
    onMemberAccepted: async () => {},
    onMemberRemoved: async () => {},
    reservedSeats: async () => 0,
    checkSeatAvailable: async () => true,
    seatFor: async () => false,
};

let current: SeatHooks = { ...noop };

export function getSeatHooks(): SeatHooks {
    return current;
}

/** Register (part of) the implementation. Anything not given keeps its no-op default. */
export function setSeatHooks(impl: Partial<SeatHooks>): void {
    current = { ...current, ...impl };
}

export function resetSeatHooks(): void {
    current = { ...noop };
}

type Logger = { warn?: (...args: any[]) => void } | undefined;

/** Run a hook call; on any error log it and return the fallback. A seat hook must never break the caller. */
export async function safely<T>(name: string, fn: () => Promise<T>, fallback: T, log?: Logger): Promise<T> {
    try {
        return await fn();
    } catch (err: any) {
        log?.warn?.({ err: err?.message, hook: name }, "[SEATS] hook failed, using the default");
        return fallback;
    }
}
