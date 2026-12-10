/**
 * Guards for the Grafana files that cannot be unit tested any other way. Each check here is a way the alerts silently stopped working:
 * a data source uid with the wrong letter case, a query Grafana will not alert on, a threshold that never (or always) fires, an empty
 * result being read as an outage, and a webhook address committed to the repository.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const provisioning = path.resolve(__dirname, "../../../../infra/grafana/provisioning");
const alerting = path.join(provisioning, "alerting");
const read = (...p: string[]) => readFileSync(path.join(...p), "utf8");

const ruleFiles = readdirSync(alerting).filter((f) => f.endsWith("-alerts.yml"));
interface Rule { file: string; uid: string; text: string; expr: string }
const rules: Rule[] = ruleFiles.flatMap((file) => {
    const text = read(alerting, file);
    return text.split(/\n      - uid: /).slice(1).map((chunk) => {
        const uid = chunk.split("\n")[0].trim();
        const exprBlock = chunk.match(/\n\s+expr:\s*([\s\S]*?)\n\s+instant:/);
        // an expression may be a plain scalar, a block scalar (|), or a quoted string: compare the PromQL itself, without the YAML quotes
        const raw = (exprBlock?.[1] ?? "").replace(/^\|\s*/, "").replace(/\s+/g, " ").trim();
        return { file, uid, text: chunk, expr: raw.replace(/^'([\s\S]*)'$/, "$1").replace(/^"([\s\S]*)"$/, "$1").trim() };
    });
});

describe("alert rule files", () => {
    it("are found, with their rules", () => {
        expect(ruleFiles.length).toBeGreaterThanOrEqual(4);
        expect(rules.length).toBeGreaterThanOrEqual(43);
        expect(new Set(rules.map((r) => r.uid)).size).toBe(rules.length);
    });

    it("point at a data source uid that exists, letter case included", () => {
        const defined = [...read(provisioning, "datasources/datasources.yml").matchAll(/uid: (\S+)/g)].map((m) => m[1]);
        const used = new Set(rules.flatMap((r) => [...r.text.matchAll(/datasourceUid: (\S+)/g)].map((m) => m[1])));
        for (const uid of used) expect(defined).toContain(uid);
    });

    it.each(rules.map((r) => [`${r.file}: ${r.uid}`, r] as const))("%s asks Prometheus for one value now (instant), which Grafana can alert on", (_name, r) => {
        expect(r.text).toMatch(/instant: true/);
        expect(r.text).toMatch(/range: false/);
    });

    it.each(rules.map((r) => [`${r.file}: ${r.uid}`, r] as const))("%s has a threshold that cannot be read as 'normal' when it matches", (_name, r) => {
        expect(r.expr, "expression not found").not.toBe("");
        // Grafana reads a value of 0 as "not firing", so an equality to plain 0 never alerts; and a query with no comparison alerts on any non-zero number.
        expect(r.expr).not.toMatch(/(==|!=)\s*0\s*$/);
        expect(r.expr).toMatch(/(>=|<=|>|<|==|!=)\s*(bool\s+)?[\d.]+\s*$/);
        // "< 3" keeps the matching value, which can be 0 (zero campaigns is below 3 and reads as normal), so it needs bool as well
        if (/(<|<=)\s*[\d.]+\s*$/.test(r.expr)) expect(r.expr).toMatch(/bool/);
    });

    it.each(rules.map((r) => [`${r.file}: ${r.uid}`, r] as const))("%s treats an empty result as healthy, except the rule that watches the scrape", (_name, r) => {
        const watchesScrape = r.uid === "api-metrics-target-down";
        expect(r.text).toMatch(watchesScrape ? /noDataState: Alerting/ : /noDataState: OK/);
    });
});

describe("notifications", () => {
    const text = read(alerting, "notifications.yml");

    it("define the receiver the policy names, in the same file, with the settings inside a receivers list", () => {
        expect(text).toMatch(/receivers:\s*\n\s+- uid: \S+\s*\n\s+type: discord/);
        const policy = text.match(/policies:[\s\S]*?receiver: "([^"]+)"/)?.[1];
        expect(policy).toBeTruthy();
        expect(text).toContain(`name: "${policy}"`);
    });

    it("read the webhook address from the environment", () => {
        expect(text).toContain('url: "${DISCORD_WEBHOOK_URL}"');
    });

    it("are in the folder Grafana reads, and the old folders it ignores are gone", () => {
        const dirs = readdirSync(provisioning);
        expect(dirs).not.toContain("contactpoints");
        expect(dirs).not.toContain("notifications");
    });
});

describe("secrets", () => {
    it("no Discord webhook address or Grafana password is written in the repository's Grafana, Promtail or compose files", () => {
        const v2 = path.resolve(provisioning, "../../..");
        const files = [
            ...readdirSync(alerting).map((f) => path.join(alerting, f)),
            path.join(v2, "docker-compose.yml"),
            path.join(v2, "infra/promtail/promtail-config.yml"),
            path.join(v2, "infra/grafana/provisioning/datasources/datasources.yml"),
        ].filter((f) => !f.endsWith("env.grafana.example"));
        for (const f of files) {
            const content = readFileSync(f, "utf8");
            expect(content, f).not.toMatch(/discord\.com\/api\/webhooks\/\d+\/[\w-]{20,}/);
            expect(content, f).not.toMatch(/GF_SECURITY_ADMIN_PASSWORD:\s*\S/);
            expect(content, f).not.toMatch(/AUTH="admin:/);
        }
    });
});
