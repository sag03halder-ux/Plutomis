import fp from "fastify-plugin";
import client from "prom-client";
import { query } from "@plutomis/db";
import { metricRoute } from "../lib/metric-route.js";
import { CRON_JOB_DEFINITIONS } from "../queues/cron-definitions.js";
import { setIssueGauges } from "../lib/ops-metrics.js";
import { hasBearerToken, isInternalRequest } from "../lib/internal-request.js";
import { collectIssues } from "../services/admin-health.service.js";
export default fp(async (fastify) => {
    fastify.log.info("📊 Initializing Prometheus metrics plugin...");
    // Clear registry to prevent duplicate registrations in dynamic reloads
    client.register.clear();
    // 1. Collect default Node.js system metrics
    client.collectDefaultMetrics({ prefix: "plutomis_api_" });
    // 2. Custom HTTP metrics
    const httpRequestsTotal = new client.Counter({
        name: "plutomis_http_requests_total",
        help: "Total number of HTTP requests processed",
        labelNames: ["method", "route", "status_code"],
    });
    const httpRequestDuration = new client.Histogram({
        name: "plutomis_http_request_duration_seconds",
        help: "HTTP request latency in seconds",
        labelNames: ["method", "route", "status_code"],
        buckets: [0.01, 0.05, 0.1, 0.3, 0.5, 0.9, 1.5, 3, 5, 10], // latencies from 10ms to 10s
    });
    // 3. BullMQ metrics (gauge tracking queue states)
    const bullmqJobsGauge = new client.Gauge({
        name: "plutomis_bullmq_queue_jobs",
        help: "Current number of BullMQ jobs in each queue by status",
        labelNames: ["queue", "status"],
    });
    const campaignsActiveGauge = new client.Gauge({
        name: "plutomis_campaigns_active",
        help: "Number of campaigns with status active",
    });
    const leadsByStatusGauge = new client.Gauge({
        name: "plutomis_leads_by_status",
        help: "Number of leads grouped by status",
        labelNames: ["status"],
    });
    const leadsProcessedCounter = new client.Counter({
        name: "plutomis_leads_processed_total",
        help: "Cumulative count of leads that have left pending status (snapshot delta on scrape)",
    });
    // Decorate fastify with the client registry
    fastify.decorate("metrics", client);
    // 4. Record latency and request rate in Fastify hooks
    const startTimes = new WeakMap();
    fastify.addHook("onRequest", async (request, reply) => {
        startTimes.set(request, process.hrtime());
    });
    fastify.addHook("onResponse", async (request, reply) => {
        const startTime = startTimes.get(request);
        if (!startTime)
            return;
        const diff = process.hrtime(startTime);
        const durationInSeconds = diff[0] + diff[1] / 1e9;
        const method = request.method;
        const route = metricRoute(request);
        const statusCode = String(reply.statusCode);
        // Record metrics
        httpRequestsTotal.inc({ method, route, status_code: statusCode });
        httpRequestDuration.observe({ method, route, status_code: statusCode }, durationInSeconds);
    });
    let lastProcessedLeadCount = 0;
    async function refreshDatabaseMetrics() {
        if (!fastify.db)
            return;
        try {
            const activeCampaigns = await query(`SELECT COUNT(*) as count FROM campaigns WHERE status = ?`, ["active"]);
            const activeRow = activeCampaigns[0];
            campaignsActiveGauge.set(Number(activeRow?.count ?? 0));
            const statusRows = await query(`SELECT status, COUNT(*) as count FROM leads GROUP BY status`);
            const seenStatuses = new Set();
            let processedCount = 0;
            for (const row of statusRows) {
                const status = row.status ?? "unknown";
                const count = Number(row.count ?? 0);
                leadsByStatusGauge.set({ status }, count);
                seenStatuses.add(status);
                if (status !== "pending") {
                    processedCount += count;
                }
            }
            leadsByStatusGauge.reset();
            for (const row of statusRows) {
                const status = row.status ?? "unknown";
                leadsByStatusGauge.set({ status }, Number(row.count ?? 0));
            }
            const delta = Math.max(0, processedCount - lastProcessedLeadCount);
            if (delta > 0) {
                leadsProcessedCounter.inc(delta);
            }
            lastProcessedLeadCount = processedCount;
        }
        catch (error) {
            fastify.log.warn(`⚠️ Failed to refresh database metrics: ${error}`);
        }
    }
    // The admin portal's health check as numbers. It runs a handful of queries, so it is cached for a minute however often Prometheus scrapes.
    let issuesCheckedAt = 0;
    async function refreshIssueGauges() {
        if (Date.now() - issuesCheckedAt < 60_000) return;
        issuesCheckedAt = Date.now();
        try {
            setIssueGauges(await collectIssues({ crons: CRON_JOB_DEFINITIONS, queues: fastify.queues }, fastify.log));
        }
        catch (error) {
            fastify.log.warn(`⚠️ Failed to refresh admin issue metrics: ${error}`);
        }
    }
    // 5. Register the public scrape endpoint `/metrics`
    fastify.get("/metrics", async (request, reply) => {
        // Who may read this: a scraper inside the docker network (Prometheus; no forwarding headers, private source address) always;
        // anyone else only with `Authorization: Bearer <METRICS_TOKEN>`. With METRICS_TOKEN unset the public gets a plain 404.
        if (!isInternalRequest(request)) {
            const token = process.env.METRICS_TOKEN;
            if (!token)
                return reply.code(404).send({ success: false, error: "Not found" });
            if (!hasBearerToken(request, token))
                return reply.code(401).send({ success: false, error: "Unauthorized" });
        }
        await refreshDatabaseMetrics();
        await refreshIssueGauges();
        // Dynamically update BullMQ job counts on each scrape
        if (fastify.queues) {
            const queueEntries = Object.entries(fastify.queues);
            for (const [queueName, queue] of queueEntries) {
                try {
                    const counts = await queue.getJobCounts();
                    // Set gauges
                    bullmqJobsGauge.set({ queue: queue.name, status: "active" }, counts.active);
                    bullmqJobsGauge.set({ queue: queue.name, status: "completed" }, counts.completed);
                    bullmqJobsGauge.set({ queue: queue.name, status: "failed" }, counts.failed);
                    bullmqJobsGauge.set({ queue: queue.name, status: "delayed" }, counts.delayed);
                    bullmqJobsGauge.set({ queue: queue.name, status: "waiting" }, counts.waiting);
                }
                catch (error) {
                    fastify.log.warn(`⚠️ Failed to fetch metrics for queue ${queueName}: ${error}`);
                }
            }
        }
        reply
            .header("Content-Type", client.register.contentType)
            .send(await client.register.metrics());
    });
    fastify.log.info("✅ Prometheus metrics registered successfully under /metrics!");
});
