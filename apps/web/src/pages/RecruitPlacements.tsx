"use client";

/**
 * Recruit > Placements (agency mode): every placement with its fee, guarantee and invoice status, and the revenue view: placements and fees per month,
 * per client and per recruiter. Each currency is added up on its own. The invoice status is a plain field: no invoice is made and nothing is charged.
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { HandCoins, Trash2 } from "lucide-react";
import { ConfirmDialog, EmptyState, MetricTile, PageContainer, PageHeader, SectionCard, SegmentedFilter, StatusBadge } from "@/components/ds";
import { formatDay } from "@/components/crm/crm-format";
import { RowsSkeleton } from "@/components/recruit/RecruitBits";
import { AgencyError } from "@/components/recruit/agency/AgencyBits";
import { useDeletePlacement, useMemberNames, usePatchPlacement, usePlacements, useRevenue } from "@/components/recruit/agency/agency-hooks";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useWorkspaceRole } from "@/hooks/useCrm";
import type { InvoiceStatus, Money } from "@/lib/api/recruit-agency-api";
import { INVOICE_LABEL, INVOICE_TONE, amountText, monthLabel, moneyText } from "@/lib/recruit-agency";

type Period = "12m" | "year" | "all";
function rangeOf(p: Period): { from?: string } {
  const now = new Date();
  if (p === "year") return { from: `${now.getUTCFullYear()}-01-01` };
  if (p === "12m") return { from: new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10) };
  return {};
}

function Breakdown({ title, rows, empty }: { title: string; rows: Array<{ key: string; label: React.ReactNode; placements: number; fees: Money }>; empty: string }) {
  return (
    <SectionCard title={title} flush>
      {!rows.length ? <p className="px-4 py-6 text-sm text-muted-foreground">{empty}</p> : (
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground"><tr><th className="px-4 py-2 font-medium" scope="col">{title.replace("By ", "").replace(/^./, (c) => c.toUpperCase())}</th><th className="px-4 py-2 text-right font-medium" scope="col">Placements</th><th className="px-4 py-2 text-right font-medium" scope="col">Fees</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.key} className="border-t"><td className="px-4 py-2">{r.label}</td><td className="px-4 py-2 text-right tabular-nums">{r.placements}</td><td className="px-4 py-2 text-right font-medium tabular-nums">{moneyText(r.fees, "Not set")}</td></tr>)}</tbody>
        </table>
      )}
    </SectionCard>
  );
}

export default function RecruitPlacements() {
  const { canWrite } = useWorkspaceRole();
  const { nameOf } = useMemberNames();
  const [period, setPeriod] = useState<Period>("12m");
  const [invoice, setInvoice] = useState<"all" | InvoiceStatus>("all");
  const range = useMemo(() => rangeOf(period), [period]);
  const summary = useRevenue(range);
  const list = usePlacements({ ...range, invoice_status: invoice === "all" ? undefined : invoice });
  const patch = usePatchPlacement();
  const del = useDeletePlacement();
  const [confirm, setConfirm] = useState<string | null>(null);
  const s = summary.data;
  const inGuarantee = (list.data ?? []).filter((p) => p.in_guarantee).length;

  return (
    <PageContainer width="wide">
      <PageHeader title="Placements" documentTitle="Placements" description="Who you placed, the fees and what is paid. Fees come from each client's terms; you can change any of them." />
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedFilter label="Period" value={period} onChange={(v) => setPeriod(v as Period)} options={[{ value: "12m", label: "Last 12 months" }, { value: "year", label: "This year" }, { value: "all", label: "All time" }]} />
      </div>
      {summary.isError ? (
        <div className="mt-4"><AgencyError error={summary.error} what="your placements" onRetry={() => summary.refetch()} /></div>
      ) : (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <MetricTile label="Placements" value={s ? s.totals.placements : undefined} state={summary.isLoading ? "loading" : "ready"} window="By start date" />
            <MetricTile label="Fees" value={s ? moneyText(s.totals.fees) : undefined} state={summary.isLoading ? "loading" : "ready"} definition="Every placement's fee in the period, each currency on its own" />
            <MetricTile label="Not paid yet" value={s ? moneyText(s.totals.unpaid, "Nothing") : undefined} state={summary.isLoading ? "loading" : "ready"} definition="Fees marked Not invoiced or Invoice sent" />
            <MetricTile label="In guarantee now" value={list.data ? inGuarantee : undefined} state={list.isLoading ? "loading" : "ready"} definition="Started, and the guarantee has not ended yet" />
          </div>
          <div className="mt-6 grid gap-6 lg:grid-cols-3">
            <Breakdown title="By month" empty="No placements in this period." rows={(s?.by_month ?? []).map((m) => ({ key: m.month, label: monthLabel(m.month), placements: m.placements, fees: m.fees }))} />
            <Breakdown title="By client" empty="No placements in this period." rows={(s?.by_client ?? []).map((c) => ({ key: c.client_id ?? "none", label: c.client_id ? <Link className="underline underline-offset-2" to={`/recruit/clients/${c.client_id}`}>{c.name}</Link> : c.name, placements: c.placements, fees: c.fees }))} />
            <Breakdown title="By recruiter" empty="No placements in this period." rows={(s?.by_recruiter ?? []).map((r) => ({ key: r.recruiter_id ?? "none", label: nameOf(r.recruiter_id), placements: r.placements, fees: r.fees }))} />
          </div>
        </>
      )}
      <SectionCard
        title="All placements"
        className="mt-6"
        flush
        actions={<Select value={invoice} onValueChange={(v) => setInvoice(v as typeof invoice)}><SelectTrigger className="h-9 w-44 max-sm:h-11" aria-label="Invoice status"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Any invoice status</SelectItem>{(Object.keys(INVOICE_LABEL) as InvoiceStatus[]).map((k) => <SelectItem key={k} value={k}>{INVOICE_LABEL[k]}</SelectItem>)}</SelectContent></Select>}
      >
        {list.isError ? <div className="p-4"><AgencyError error={list.error} what="your placements" onRetry={() => list.refetch()} /></div> : list.isLoading ? <div className="p-4"><RowsSkeleton label="Loading placements" count={3} /></div> : !list.data?.length ? (
          <EmptyState icon={HandCoins} title="No placements here yet" description="Move a candidate to Placed in a job's pipeline. You add the start date and salary; the fee comes from the client's terms." className="py-12" />
        ) : (
          <>
          {/* phones: one card per placement (the table needs more width than a phone has) */}
          <ul className="divide-y sm:hidden" aria-label="Placements">
            {list.data.map((p) => (
              <li key={p.id} className="space-y-1.5 px-4 py-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <Link className="min-w-0 break-words font-medium hover:underline" to={`/recruit/jobs/${p.job_id}?candidate=${p.candidate_id}`}>{p.candidate_name ?? "Candidate"}</Link>
                  <span className="shrink-0 font-medium tabular-nums">{amountText(p.fee_amount, p.currency)}</span>
                </div>
                <p className="text-muted-foreground">{p.client_name ?? "No client"} · {p.job_title ?? "Deleted job"}</p>
                <p className="text-muted-foreground">Starts {formatDay(p.start_date)}{p.guarantee_end ? ` · guarantee to ${formatDay(p.guarantee_end)}` : ""} · {nameOf(p.recruiter_id)}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {p.in_guarantee && <StatusBadge tone="warning">In guarantee</StatusBadge>}
                  {canWrite ? (
                    <Select value={p.invoice_status} onValueChange={(v) => patch.mutate({ id: p.id, body: { invoice_status: v as InvoiceStatus } })}>
                      <SelectTrigger className="h-11 w-44" aria-label={`Invoice status for ${p.candidate_name ?? "this placement"}`}><SelectValue /></SelectTrigger>
                      <SelectContent>{(Object.keys(INVOICE_LABEL) as InvoiceStatus[]).map((k) => <SelectItem key={k} value={k}>{INVOICE_LABEL[k]}</SelectItem>)}</SelectContent>
                    </Select>
                  ) : <StatusBadge tone={INVOICE_TONE[p.invoice_status]}>{INVOICE_LABEL[p.invoice_status]}</StatusBadge>}
                  {canWrite && <Button variant="ghost" size="icon" aria-label={`Delete the placement of ${p.candidate_name ?? "this candidate"}`} onClick={() => setConfirm(p.id)} className="size-11"><Trash2 aria-hidden /></Button>}
                </div>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[820px] text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr><th className="px-4 py-2 font-medium" scope="col">Candidate</th><th className="px-4 py-2 font-medium" scope="col">Client and job</th><th className="px-4 py-2 font-medium" scope="col">Starts</th><th className="px-4 py-2 font-medium" scope="col">Guarantee ends</th><th className="px-4 py-2 text-right font-medium" scope="col">Fee</th><th className="px-4 py-2 font-medium" scope="col">Invoice</th><th className="px-4 py-2 font-medium" scope="col">Recruiter</th>{canWrite && <th className="w-10 px-2 py-2" scope="col"><span className="sr-only">Actions</span></th>}</tr>
              </thead>
              <tbody>
                {list.data.map((p) => (
                  <tr key={p.id} className="border-t align-top">
                    <td className="px-4 py-3"><Link className="font-medium hover:underline" to={`/recruit/jobs/${p.job_id}?candidate=${p.candidate_id}`}>{p.candidate_name ?? "Candidate"}</Link></td>
                    <td className="px-4 py-3"><span className="block">{p.client_name ?? "No client"}</span><span className="text-xs text-muted-foreground">{p.job_title ?? "Deleted job"}</span></td>
                    <td className="px-4 py-3 tabular-nums">{formatDay(p.start_date)}</td>
                    <td className="px-4 py-3 tabular-nums">{p.guarantee_end ? formatDay(p.guarantee_end) : "None"}{p.in_guarantee && <StatusBadge tone="warning" className="ml-2">In guarantee</StatusBadge>}</td>
                    <td className="px-4 py-3 text-right tabular-nums"><span className="font-medium">{amountText(p.fee_amount, p.currency)}</span>{p.fee_edited && <span className="block text-xs text-muted-foreground">Changed by hand</span>}</td>
                    <td className="px-4 py-3">
                      {canWrite ? (
                        <Select value={p.invoice_status} onValueChange={(v) => patch.mutate({ id: p.id, body: { invoice_status: v as InvoiceStatus } })}>
                          <SelectTrigger className="h-8 w-36 max-sm:h-11" aria-label={`Invoice status for ${p.candidate_name ?? "this placement"}`}><SelectValue /></SelectTrigger>
                          <SelectContent>{(Object.keys(INVOICE_LABEL) as InvoiceStatus[]).map((k) => <SelectItem key={k} value={k}>{INVOICE_LABEL[k]}</SelectItem>)}</SelectContent>
                        </Select>
                      ) : <StatusBadge tone={INVOICE_TONE[p.invoice_status]}>{INVOICE_LABEL[p.invoice_status]}</StatusBadge>}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{nameOf(p.recruiter_id)}</td>
                    {canWrite && <td className="px-2 py-2"><Button variant="ghost" size="icon" aria-label={`Delete the placement of ${p.candidate_name ?? "this candidate"}`} onClick={() => setConfirm(p.id)} className="max-sm:size-11"><Trash2 aria-hidden /></Button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </SectionCard>
      <ConfirmDialog open={!!confirm} onOpenChange={(o) => { if (!o) setConfirm(null); }} title="Delete this placement?" description="It leaves the revenue view. The candidate stays at their stage; move them yourself if the placement fell through." confirmLabel="Delete" destructive onConfirm={() => del.mutateAsync(confirm!).then(() => setConfirm(null))} />
    </PageContainer>
  );
}
