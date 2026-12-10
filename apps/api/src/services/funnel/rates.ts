/**
 * The one way a rate leaves the funnel service (research/funnel-view.md 2.7): always the counts, the percentage only when
 * there is something to divide by, and a flag when the sample is small.
 *   denominator 0     no rate (the UI shows a dash, never 0 percent)
 *   denominator < 5   counts only: no rate is given
 *   denominator < 20  rate given and marked directional
 */
export const DIRECTIONAL_BELOW = 20;
export const COUNTS_ONLY_BELOW = 5;

export type Rate = { numerator: number; denominator: number; rate: number | null; directional: boolean; counts_only: boolean };

export function makeRate(numerator: number, denominator: number): Rate {
    const den = Math.max(0, denominator);
    const num = Math.max(0, Math.min(numerator, den));
    return {
        numerator: num,
        denominator: den,
        rate: den >= COUNTS_ONLY_BELOW ? num / den : null,
        directional: den < DIRECTIONAL_BELOW,
        counts_only: den < COUNTS_ONLY_BELOW,
    };
}
