/**
 * How often a 5-field cron pattern fires, in minutes, for the shapes this app uses (every N minutes, hourly, every N hours, daily, weekly,
 * monthly). Null for anything else, so a check that needs the interval simply skips that job. Pure.
 */
export function cronIntervalMinutes(pattern: string): number | null {
    const f = String(pattern ?? "").trim().split(/\s+/);
    if (f.length !== 5) return null;
    const [min, hour, dom, , dow] = f;
    const every = (field: string) => { const m = field.match(/^\*\/(\d+)$/); return m ? Number(m[1]) : null; };
    const fixed = (field: string) => /^\d+$/.test(field);
    if (min === "*" && hour === "*" && dom === "*" && dow === "*") return 1;
    if (every(min) !== null && hour === "*" && dom === "*" && dow === "*") return every(min);
    if (fixed(min) && hour === "*" && dom === "*" && dow === "*") return 60;
    if (fixed(min) && every(hour) !== null && dom === "*" && dow === "*") return (every(hour) as number) * 60;
    if (fixed(min) && /^\d+$/.test(hour) && dom === "*" && dow === "*") return 24 * 60;
    if (fixed(min) && /^\d+$/.test(hour) && dom === "*" && /^[\d,-]+$/.test(dow)) return 7 * 24 * 60;
    if (fixed(min) && /^\d+$/.test(hour) && /^\d+$/.test(dom) && dow === "*") return 30 * 24 * 60;
    return null;
}
