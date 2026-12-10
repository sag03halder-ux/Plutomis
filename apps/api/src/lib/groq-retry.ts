const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function runGroqChatWith429Retry(apiCall, options = {}) {
    const { maxRetries = 3, baseDelayMs = 2000, log } = options;
    let lastError;
    let retryCount = 0;
    while (retryCount <= maxRetries) {
        try {
            return await apiCall();
        }
        catch (error) {
            lastError = error;
            const err = error;
            const errorMessage = err?.message || String(error);
            const isRequestTooLarge = err?.status === 413 ||
                /\b413\b/.test(errorMessage) ||
                /request too large/i.test(errorMessage);
            if (isRequestTooLarge)
                throw error;
            const is429 = err?.status === 429 ||
                /\b429\b/.test(errorMessage) ||
                /rate limit/i.test(errorMessage);
            if (is429 && retryCount < maxRetries) {
                let waitTime = baseDelayMs * 2 ** retryCount;
                const waitMatch = errorMessage.match(/try again in ([0-9.]+)s/);
                if (waitMatch) {
                    waitTime = Math.ceil(parseFloat(waitMatch[1]) * 1000) + 500;
                }
                log?.(`Groq rate limited. Retry ${retryCount + 1}/${maxRetries} after ${waitTime}ms`);
                await sleep(waitTime);
                retryCount += 1;
                continue;
            }
            throw error;
        }
    }
    throw lastError;
}
