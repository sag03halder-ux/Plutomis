"use client";

/**
 * Recruit > Find clients (agency mode): companies hiring right now and their likely hiring managers.
 *   From your Daily ICP leads: read from leads already delivered to this workspace (no LinkedIn call).
 *   Search LinkedIn jobs: each press of Search, Show more or Find hiring managers is ONE LinkedIn call through your account, counted against its daily
 *   Recruit budget (shown).
 * "Add as client" makes a prospect client. "Save as list" puts the chosen people in a list; outreach is a campaign you start, nothing is sent from here.
 */
import { safeExternalUrl } from "@/lib/safe-link";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Building2, ExternalLink, ListPlus, Loader2, Search, Send, UserSearch } from "lucide-react";
import { toast } from "sonner";
import { InlineNotice } from "@/components/campaigns/targeting";
import { CreateCampaignModal } from "@/components/campaigns/CreateCampaignModal";
import { BulkBar, EmptyState, PageContainer, PageHeader, PersonAvatar, RouteTabs, SegmentedFilter, StatusBadge } from "@/components/ds";
import { timeAgo } from "@/components/crm/crm-format";
import { RowsSkeleton } from "@/components/recruit/RecruitBits";
import { useRecruitAccounts } from "@/components/recruit/recruit-hooks";
import { AgencyError } from "@/components/recruit/agency/AgencyBits";
import { ClientFormDialog } from "@/components/recruit/agency/ClientForm";
import { useHiringFromLeads, useMemberNames } from "@/components/recruit/agency/agency-hooks";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { agencyApi, type HiringCompany, type HiringPerson } from "@/lib/api/recruit-agency-api";

const personKey = (p: HiringPerson) => p.profile_id ?? p.lead_id ?? p.name;

function CompanyCard({ c, selected, onToggle, onAddClient, onManagers, finding, canWrite }: {
  c: HiringCompany; selected: Map<string, HiringPerson>; onToggle: (p: HiringPerson) => void; onAddClient: (c: HiringCompany) => void; onManagers?: (c: HiringCompany) => void; finding?: boolean; canWrite: boolean;
}) {
  const { nameOf } = useMemberNames();
  return (
    <li className="rounded-xl border bg-card p-4" data-testid="hiring-company">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="break-words text-base font-semibold">{c.name}</h2>
          <p className="text-sm text-muted-foreground">{[c.industry, c.headcount ? `${c.headcount.toLocaleString("en-US")} people` : null, c.website].filter(Boolean).join(" · ") || "Company details not known yet"}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {c.client ? (
            <Link to={`/recruit/clients/${c.client.id}`}><StatusBadge tone="success" dot={false}>Client: {c.client.name}{c.client.owner_id ? `, ${nameOf(c.client.owner_id)}` : ""}</StatusBadge></Link>
          ) : canWrite ? (
            <Button size="sm" variant="outline" onClick={() => onAddClient(c)} className="max-sm:h-11"><Building2 aria-hidden /> Add as client</Button>
          ) : null}
          {onManagers && canWrite && c.linkedin_company_id && (
            <Button size="sm" variant="ghost" onClick={() => onManagers(c)} disabled={finding} className="max-sm:h-11" title="One LinkedIn call through your account">
              {finding ? <Loader2 className="animate-spin" aria-hidden /> : <UserSearch aria-hidden />} Find hiring managers
            </Button>
          )}
        </div>
      </div>
      <ul className="mt-3 space-y-1 text-sm" aria-label={`Open roles at ${c.name}`}>
        {c.roles.slice(0, 6).map((r) => (
          <li key={r.title} className="flex flex-wrap items-center gap-x-2">
            <span className="font-medium">{r.title}</span>
            {r.location && <span className="text-muted-foreground">{r.location}</span>}
            {r.posted_at && <span className="text-muted-foreground">{c.source === "daily_leads" ? "found" : "posted"} {timeAgo(r.posted_at)}</span>}
            {safeExternalUrl(r.url) && <a href={safeExternalUrl(r.url) ?? undefined} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs underline underline-offset-2">Posting<ExternalLink className="size-3" aria-hidden /><span className="sr-only"> for {r.title} (opens LinkedIn)</span></a>}
          </li>
        ))}
        {c.roles.length > 6 && <li className="text-xs text-muted-foreground">and {c.roles.length - 6} more roles</li>}
      </ul>
      {c.people.length > 0 && (
        <div className="mt-3 border-t pt-3">
          <p className="mb-2 text-xs font-medium text-muted-foreground">Likely hiring managers</p>
          <ul className="grid gap-2 sm:grid-cols-2">
            {c.people.map((p) => (
              <li key={personKey(p)} className="flex items-start gap-2">
                {canWrite && p.profile_id && <Checkbox checked={selected.has(personKey(p))} onCheckedChange={() => onToggle(p)} aria-label={`Choose ${p.name}`} className="mt-1" />}
                <PersonAvatar name={p.name} src={p.picture_url} className="size-7 shrink-0" />
                <span className="min-w-0 text-sm"><span className="block font-medium">{p.name}</span><span className="line-clamp-1 block text-xs text-muted-foreground">{p.headline || "No headline"}</span></span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

function SaveListDialog({ people, open, onOpenChange, onSaved }: { people: HiringPerson[]; open: boolean; onOpenChange: (o: boolean) => void; onSaved: (r: { lead_sheet_id: string; name: string; account: string | null }) => void }) {
  const accounts = useRecruitAccounts();
  const [name, setName] = useState(`Hiring managers ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" })}`);
  const [account, setAccount] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const r = await agencyApi.saveList({ name: name.trim(), people, linkedin_account_id: account || null });
      toast.success(`${r.added} people saved to ${r.name}`, { description: "Nobody is contacted until you start a campaign on the list." });
      onSaved({ lead_sheet_id: r.lead_sheet_id, name: r.name, account: account || null });
      onOpenChange(false);
    } catch (e) {
      toast.error("Could not save the list", { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Save {people.length === 1 ? "1 person" : `${people.length} people`} as a list</DialogTitle>
          <DialogDescription>The list works like any other list: start a campaign on it when you are ready. Your daily limits and working hours apply.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div><Label htmlFor="bd-list-name" className="mb-1.5 block">List name</Label><Input id="bd-list-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={255} className="max-sm:h-11" /></div>
          <div>
            <Label htmlFor="bd-list-acc" className="mb-1.5 block">LinkedIn account for the campaign</Label>
            <Select value={account} onValueChange={setAccount}><SelectTrigger id="bd-list-acc" className="max-sm:h-11"><SelectValue placeholder="Choose later" /></SelectTrigger><SelectContent>{(accounts.data ?? []).map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent></Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} className="max-sm:h-11">Cancel</Button>
          <Button disabled={!name.trim() || busy} onClick={save} className="max-sm:h-11">{busy ? <Loader2 className="animate-spin" aria-hidden /> : <ListPlus aria-hidden />} Save list</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FromLeads({ selected, onToggle, onAddClient, canWrite }: { selected: Map<string, HiringPerson>; onToggle: (p: HiringPerson) => void; onAddClient: (c: HiringCompany) => void; canWrite: boolean }) {
  const [q, setQ] = useState("");
  const [days, setDays] = useState("30");
  const r = useHiringFromLeads({ q: q.trim() || undefined, days: Number(days) });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by company, role or industry" aria-label="Filter companies" className="h-9 w-full sm:w-72 max-sm:h-11" />
        <SegmentedFilter label="Found in the last" value={days} onChange={setDays} options={[{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }]} />
      </div>
      <p className="text-xs text-muted-foreground">Read from the leads your Daily ICP leads lists already found. No LinkedIn call.</p>
      {r.isError ? <AgencyError error={r.error} what="hiring companies" onRetry={() => r.refetch()} /> : r.isLoading ? <RowsSkeleton label="Loading hiring companies" /> : !r.data?.sheets ? (
        <EmptyState icon={Building2} title="No Daily ICP leads list yet" description="Daily ICP leads find companies that are hiring and their decision makers every day. Set one up in Lists, or search LinkedIn jobs here." action={{ label: "Open Lists", href: "/lists" }} className="rounded-xl border border-dashed py-12" />
      ) : !r.data.companies.length ? (
        <EmptyState variant="no-results" title="No hiring companies in this period" description="Try a longer period or clear the filter." className="rounded-xl border border-dashed py-12" />
      ) : (
        <ul className="grid gap-3" aria-label="Hiring companies">{r.data.companies.map((c) => <CompanyCard key={c.key} c={c} selected={selected} onToggle={onToggle} onAddClient={onAddClient} canWrite={canWrite} />)}</ul>
      )}
    </div>
  );
}

function FromLinkedIn({ selected, onToggle, onAddClient, canWrite }: { selected: Map<string, HiringPerson>; onToggle: (p: HiringPerson) => void; onAddClient: (c: HiringCompany) => void; canWrite: boolean }) {
  const accounts = useRecruitAccounts(true);
  const [account, setAccount] = useState("");
  const [keywords, setKeywords] = useState("");
  const [posted, setPosted] = useState("7");
  const [companies, setCompanies] = useState<HiringCompany[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [finding, setFinding] = useState<string | null>(null);
  const acc = account || accounts.data?.[0]?.id || "";
  const leftNow = left ?? accounts.data?.find((a) => a.id === acc)?.calls_left ?? null;

  const run = async (more: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await agencyApi.searchJobs({ keywords: keywords.trim(), account_id: acc, posted_within_days: Number(posted), cursor: more ? cursor : null });
      setCompanies((prev) => {
        if (!more || !prev) return r.companies;
        const byKey = new Map(prev.map((c) => [c.key, c]));
        for (const c of r.companies) { const old = byKey.get(c.key); byKey.set(c.key, old ? { ...old, roles: [...old.roles, ...c.roles.filter((x) => !old.roles.some((o) => o.title === x.title))] } : c); }
        return [...byKey.values()];
      });
      setCursor(r.cursor);
      setLeft(r.calls_left);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The search did not run");
    } finally {
      setBusy(false);
    }
  };
  const managers = async (c: HiringCompany) => {
    setFinding(c.key);
    try {
      const r = await agencyApi.hiringManagers({ company_id: c.linkedin_company_id!, account_id: acc });
      setCompanies((prev) => (prev ?? []).map((x) => (x.key === c.key ? { ...x, people: r.people } : x)));
      setLeft(r.calls_left);
      if (!r.people.length) toast.info(`No likely hiring managers found at ${c.name}`);
    } catch (e) {
      toast.error("Could not find hiring managers", { description: e instanceof Error ? e.message : undefined });
    } finally {
      setFinding(null);
    }
  };

  if (accounts.data && !accounts.data.length) {
    return <EmptyState icon={Search} title="Connect a LinkedIn account to search" description="The jobs search runs through your own LinkedIn account, with its daily budget." action={{ label: "LinkedIn accounts", href: "/accounts" }} className="rounded-xl border border-dashed py-12" />;
  }
  return (
    <div className="space-y-4">
      <form className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); if (keywords.trim() && acc) void run(false); }}>
        <div><Label htmlFor="bd-kw" className="mb-1.5 block">Roles companies are hiring for</Label><Input id="bd-kw" value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="backend engineer" maxLength={200} className="max-sm:h-11" /></div>
        <div>
          <Label htmlFor="bd-posted" className="mb-1.5 block">Posted in the last</Label>
          <Select value={posted} onValueChange={setPosted}><SelectTrigger id="bd-posted" className="max-sm:h-11"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="1">Day</SelectItem><SelectItem value="7">Week</SelectItem><SelectItem value="30">Month</SelectItem></SelectContent></Select>
        </div>
        <div>
          <Label htmlFor="bd-acc" className="mb-1.5 block">LinkedIn account</Label>
          <Select value={acc} onValueChange={(v) => { setAccount(v); setLeft(null); }}><SelectTrigger id="bd-acc" className="max-sm:h-11"><SelectValue placeholder="Choose" /></SelectTrigger><SelectContent>{(accounts.data ?? []).map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent></Select>
        </div>
        <Button type="submit" disabled={!keywords.trim() || !acc || busy || canWrite === false} className="max-sm:h-11">{busy && !cursor ? <Loader2 className="animate-spin" aria-hidden /> : <Search aria-hidden />} Search</Button>
        <p className="text-xs text-muted-foreground sm:col-span-4">Each search, Show more and Find hiring managers is one LinkedIn call through this account.{leftNow !== null ? ` About ${leftNow} left today.` : ""}</p>
      </form>
      {error && <InlineNotice tone="danger" title="The search did not run">{error}</InlineNotice>}
      {companies === null ? (
        <EmptyState icon={Search} title="Search for companies that are hiring" description="Type the roles you place, like backend engineer or account executive. You get the companies posting them, with a link to each posting." className="rounded-xl border border-dashed py-12" />
      ) : !companies.length ? (
        <EmptyState variant="no-results" title="No postings found" description="Try broader words or a longer period." className="rounded-xl border border-dashed py-12" />
      ) : (
        <>
          <ul className="grid gap-3" aria-label="Hiring companies">{companies.map((c) => <CompanyCard key={c.key} c={c} selected={selected} onToggle={onToggle} onAddClient={onAddClient} onManagers={managers} finding={finding === c.key} canWrite={canWrite} />)}</ul>
          {cursor && <div className="flex justify-center"><Button variant="outline" onClick={() => run(true)} disabled={busy} className="max-sm:h-11">{busy ? <Loader2 className="animate-spin" aria-hidden /> : null} Show more</Button></div>}
        </>
      )}
    </div>
  );
}

export default function RecruitFindClients() {
  const { canWrite } = useWorkspaceRole();
  const [sp] = useSearchParams();
  const tab = sp.get("tab") === "linkedin" ? "linkedin" : "leads";
  const [selected, setSelected] = useState<Map<string, HiringPerson>>(new Map());
  const [client, setClient] = useState<HiringCompany | null>(null);
  const [saving, setSaving] = useState(false);
  const [campaign, setCampaign] = useState<{ lead_sheet_id: string; name: string } | null>(null);
  const [saved, setSaved] = useState<{ lead_sheet_id: string; name: string } | null>(null);
  const toggle = (p: HiringPerson) => setSelected((s) => { const n = new Map(s); const k = personKey(p); if (n.has(k)) n.delete(k); else n.set(k, p); return n; });
  const tabs = useMemo(() => [{ label: "From your Daily ICP leads", to: "/recruit/find-clients", active: tab === "leads" }, { label: "Search LinkedIn jobs", to: "/recruit/find-clients?tab=linkedin", active: tab === "linkedin" }], [tab]);
  const initial = client ? { name: client.name, website: client.website, linkedin_company_id: client.linkedin_company_id, status: "prospect" as const } : undefined;

  return (
    <PageContainer>
      <PageHeader title="Find clients" documentTitle="Find clients" description="Companies hiring right now, and the people who hire. Add them as clients, or save the people as a list for outreach." tabs={<RouteTabs label="Source" tabs={tabs} />} />
      {saved && (
        <InlineNotice tone="success" title={`Saved to ${saved.name}`} action={<div className="flex flex-wrap gap-2"><Button asChild size="sm" variant="outline" className="max-sm:h-11"><Link to={`/lists/${saved.lead_sheet_id}`}>Open the list</Link></Button>{canWrite && <Button size="sm" onClick={() => setCampaign(saved)} className="max-sm:h-11"><Send aria-hidden /> Start a campaign</Button>}</div>}>
          Nobody is contacted until you start a campaign and press Start.
        </InlineNotice>
      )}
      <div className={selected.size ? "mt-4 pb-20" : "mt-4"}>
        {tab === "leads" ? <FromLeads selected={selected} onToggle={toggle} onAddClient={setClient} canWrite={canWrite} /> : <FromLinkedIn selected={selected} onToggle={toggle} onAddClient={setClient} canWrite={canWrite} />}
      </div>
      <BulkBar count={selected.size} noun="chosen" onClear={() => setSelected(new Map())} className="fixed inset-x-4 bottom-4 z-30 shadow-lg sm:inset-x-auto sm:right-8">
        <Button size="sm" variant="ghost" onClick={() => setSaving(true)} className="max-sm:h-11"><ListPlus aria-hidden /> Save as list</Button>
      </BulkBar>
      <SaveListDialog people={[...selected.values()]} open={saving} onOpenChange={setSaving} onSaved={(r) => { setSaved(r); setSelected(new Map()); }} />
      <ClientFormDialog open={!!client} onOpenChange={(o) => { if (!o) setClient(null); }} initial={initial} />
      {campaign && <CreateCampaignModal isOpen onClose={() => setCampaign(null)} initialLeadSheetId={campaign.lead_sheet_id} initialName={campaign.name.slice(0, 100)} />}
    </PageContainer>
  );
}
