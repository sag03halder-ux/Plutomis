/** Bounds a wait on something that can hang (a queued Redis command while Redis is down, a processor that never resolves). */
export function withTimeout<T>(work: Promise<T>, ms: number, what = "operation"): Promise<T> {
    let timer: NodeJS.Timeout;
    const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
        timer.unref();
    });
    return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
