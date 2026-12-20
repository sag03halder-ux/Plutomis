"use client";

/**
 * Settings > Business profile: the one description of the business that every AI job reads. Built from the shared setup kit, in the style of the
 * Content Automation setup page: Company, Who you want to reach (segments), Voice (yours and the workspace default), Keywords, Red lines and How
 * we sell, with a live "Where this is used" panel that lists every consumer and the fields it reads.
 *
 * Saving writes each changed area through the API with the revision the page loaded (a 409 means someone else changed it: the page says so and lets
 * you reload their version or save yours over it). Content automation and the bots read the profile, and what is saved on the Content Automation
 * setup is written back here, so there is one copy.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { AlertTriangleIcon, HistoryIcon, InfoIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ChipInput, Field, Section, SetupSaveBar, WhereUsed, type WhereUsedEntry } from "@/components/setup-kit";
import { useStickyRails } from "@/components/ds/useStickyRails";
import { ApiError } from "@/lib/api/http";
import {
  createSegment, deleteMyVoice, deleteSegment, getBusinessProfile, saveSection, saveVoice, startFromContentSetup, updateSegment,
  type ProfileView, type WriteResult,
} from "@/lib/api/business-profile-api";
import { useBusinessProfile, useSetProfileView } from "@/hooks/useBusinessProfile";
import { SegmentsSection } from "./SegmentsSection";
import { VoiceSection } from "./VoiceSection";
import { VersionsDialog } from "./VersionsDialog";
import { AREA_LABEL, dirtyAreas, draftFromView, isNewId, segmentOps, type Area, type Draft } from "./draft";

export default function BusinessProfileSettings() {
  // "Where this is used" stays in view beside the long form
  useStickyRails();
  const query = useBusinessProfile();
  const setView = useSetProfileView();
  const view = query.data;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [base, setBase] = useState<Draft | null>(null);
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<{ current: number } | null>(null);
  const [history, setHistory] = useState(false);
  const [starting, setStarting] = useState(false);
  const loadedKey = useRef<string | null>(null);

  // take the server copy whenever it is a new one and nothing is being edited
  const adopt = useCallback((v: ProfileView) => {
    const d = draftFromView(v);
    setDraft(d);
    setBase(d);
    setRevision(v.revision);
    setConflict(null);
    loadedKey.current = `${v.revision}:${v.updated_at}`;
  }, []);
  useEffect(() => {
    if (!view) return;
    const key = `${view.revision}:${view.updated_at}`;
    if (loadedKey.current === null || (key !== loadedKey.current && draft && base && dirtyAreas(base, draft).length === 0)) adopt(view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const dirty = useMemo(() => (draft && base ? dirtyAreas(base, draft) : []), [draft, base]);
  const can = view?.permissions;
  const patch = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d));

  const save = async () => {
    if (!draft || !base || !view || dirty.length === 0) return;
    setSaving(true);
    let rev = revision;
    let latest: ProfileView = view;
    const take = (r: WriteResult) => {
      rev = r.revision;
      latest = r.view;
    };
    try {
      const todo = new Set<Area>(dirty);
      if (todo.has("company")) take(await saveSection("company", draft.company, rev, "Edited the company section"));
      if (todo.has("how_we_sell")) take(await saveSection("how_we_sell", draft.how_we_sell, rev, "Edited how we sell"));
      if (todo.has("red_lines")) take(await saveSection("red_lines", { ...draft.red_lines }, rev, "Edited the red lines"));
      if (todo.has("keywords")) take(await saveSection("keywords", { keywords: draft.keywords }, rev, "Edited the keywords"));
      if (todo.has("voice_default")) take(await saveVoice("workspace", draft.voiceDefault, rev));
      if (todo.has("segments")) {
        const ops = segmentOps(base.segments, draft.segments);
        for (const id of ops.remove) take(await deleteSegment(id, rev));
        for (const s of ops.create) {
          const { id: _id, ...fields } = s;
          take(await createSegment({ ...fields, is_primary: s.is_primary }, rev));
        }
        for (const u of ops.update) take(await updateSegment(u.id, u.patch, rev));
        if (ops.primary && !isNewId(ops.primary)) take(await updateSegment(ops.primary, { is_primary: true }, rev));
      }
      if (todo.has("voice_mine")) {
        if (draft.voiceMine) latest = (await saveVoice("mine", draft.voiceMine)).view;
        else latest = (await deleteMyVoice()).view;
      }
      setView(latest);
      adopt(latest);
      toast.success("Saved", { description: `${dirty.map((a) => AREA_LABEL[a]).join(", ")}. Content automation and the bots now use it.` });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === "conflict") {
        const current = Number((err.body as { current_revision?: number } | null)?.current_revision ?? 0);
        setConflict({ current });
      } else if (err instanceof ApiError && err.status === 403) {
        toast.error("You do not have permission to change this.");
      } else {
        toast.error(err instanceof Error ? err.message : "Could not save");
      }
      // part of the areas may have been saved before the failure: keep the edits, refresh what the server holds
      query.refetch();
    } finally {
      setSaving(false);
    }
  };

  const reloadTheirs = async () => {
    const fresh = await getBusinessProfile();
    setView(fresh);
    adopt(fresh);
  };
  const saveAnyway = async () => {
    // keep my edits, but work from their revision: only the areas I changed are written, over theirs
    const fresh = await getBusinessProfile();
    setView(fresh);
    setRevision(fresh.revision);
    setConflict(null);
    toast.message("Their changes are kept for the areas you did not edit. Save again to put yours on top.");
  };

  const fromContentSetup = async () => {
    setStarting(true);
    try {
      const out = await startFromContentSetup();
      setView(out.view);
      adopt(out.view);
      toast.success("Started from your content setup");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not copy the content setup");
    } finally {
      setStarting(false);
    }
  };

  if (query.isError && !view) {
    return (
      <Alert variant="destructive" role="alert">
        <AlertTriangleIcon className="size-4" />
        <AlertTitle>We could not load the business profile</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">
          Your saved profile is safe. {query.error instanceof Error ? query.error.message : ""}
          <Button variant="outline" size="sm" onClick={() => query.refetch()}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (!view || !draft || !base || !can) return <ProfileSkeleton />;

  const canEdit = can.can_edit_profile;
  const segCount = draft.segments.length;

  const whereUsed: WhereUsedEntry[] = view.consumers.map((c) => ({
    id: c.id,
    name: c.name,
    badge: c.status === "planned" ? <Badge variant="outline" className="font-normal">Not connected yet</Badge> : undefined,
    lines: [
      c.description,
      c.id === "reply_bot" || c.id === "booking_bot" ? (segCount === 0 ? "No audience segments yet, so no fit check." : `${segCount} audience segment${segCount === 1 ? "" : "s"} in use.`) : null,
    ].filter(Boolean) as string[],
    reads: c.reads,
    href: c.href,
    hrefLabel: c.id === "content_automation" ? "Open the content setup" : c.id === "reply_bot" ? "Open Bot" : c.id === "booking_bot" ? "Open Calendar settings" : c.id === "copilot" ? "Ask Pluto" : "Open",
  }));

  return (
    <div className="grid w-full gap-6 2xl:grid-cols-[minmax(0,1fr)_19rem]">
      <div className="min-w-0 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-2xl font-semibold tracking-tight">Business profile</h2>
            <p className="text-sm text-muted-foreground">Say it once. Content automation, the reply bot, the booking bot and Pluto all read the same description of your business.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="ghost" size="sm" className="2xl:hidden">
              <a href="#where-used">Where this is used</a>
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setHistory(true)}>
              <HistoryIcon /> Version history
            </Button>
          </div>
        </div>

        {view.updated_at && (
          <p className="text-xs text-muted-foreground">
            Last saved {formatDistanceToNow(new Date(view.updated_at), { addSuffix: true })}. {can.role === "viewer" ? "You can read the profile but not change it." : !canEdit ? "Only admins and owners can change the company, audience and red lines. You can edit your own voice." : ""}
          </p>
        )}

        {conflict && (
          <Alert role="alert" className="border-amber-500/40 bg-amber-500/5">
            <AlertTriangleIcon className="size-4" />
            <AlertTitle>Someone else changed the business profile</AlertTitle>
            <AlertDescription className="space-y-3">
              <p>Your edits are still on this screen. Reload to see their version (your edits are dropped), or keep editing and save yours on top.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={reloadTheirs}>Reload their version</Button>
                <Button type="button" size="sm" onClick={saveAnyway}>Keep my edits</Button>
              </div>
            </AlertDescription>
          </Alert>
        )}

        {view.empty && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-500/30 bg-blue-500/5 px-4 py-3 text-sm text-blue-900 dark:text-blue-100" data-testid="profile-empty">
            <p className="flex min-w-0 flex-1 items-start gap-2">
              <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                {view.content_setup_available
                  ? "Start from the content setup you already have: we can copy its keywords, audience and voice here so nothing is typed twice."
                  : "Nothing here yet. Fill in the sections below, or ask Pluto to propose a first version: you approve every change."}
              </span>
            </p>
            {view.content_setup_available && canEdit && (
              <Button type="button" size="sm" onClick={fromContentSetup} disabled={starting}>
                {starting && <Loader2Icon className="animate-spin" />} Use my content setup
              </Button>
            )}
          </div>
        )}

        <Section id="bp-company" title="Company" hint="What you do and sell, in plain words. Pluto and the bots use it to understand the business.">
          <Field id="bp-what-we-do" label="What we do">
            <Textarea id="bp-what-we-do" rows={3} maxLength={2000} readOnly={!canEdit} value={draft.company.what_we_do} onChange={(e) => patch("company", { ...draft.company, what_we_do: e.target.value })} placeholder="e.g. We run LinkedIn outreach for B2B recruiting teams" className="resize-none text-sm" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="bp-what-we-sell" label="What we sell">
              <Textarea id="bp-what-we-sell" rows={3} maxLength={2000} readOnly={!canEdit} value={draft.company.what_we_sell} onChange={(e) => patch("company", { ...draft.company, what_we_sell: e.target.value })} placeholder="The product or service, how it is packaged" className="resize-none text-sm" />
            </Field>
            <Field id="bp-offer" label="Offer" hint="The offer and how pricing is handled. Do not put prices you do not want quoted.">
              <Textarea id="bp-offer" rows={3} maxLength={2000} readOnly={!canEdit} value={draft.company.offer_summary} onChange={(e) => patch("company", { ...draft.company, offer_summary: e.target.value })} placeholder="e.g. Pilot month, then a quarterly plan" className="resize-none text-sm" />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Proof points">
              <ChipInput ariaLabel="Proof points" disabled={!canEdit} values={draft.company.proof_points} onChange={(proof_points) => patch("company", { ...draft.company, proof_points })} placeholder="120 customers, SOC 2" max={20} maxLength={200} />
            </Field>
            <Field label="Competitors">
              <ChipInput ariaLabel="Competitors" disabled={!canEdit} values={draft.company.competitors} onChange={(competitors) => patch("company", { ...draft.company, competitors })} placeholder="Name a competitor and press Enter" max={20} maxLength={120} />
            </Field>
          </div>
        </Section>

        <SegmentsSection segments={draft.segments} onChange={(s) => patch("segments", s)} canEdit={canEdit} />

        <VoiceSection
          mine={draft.voiceMine}
          workspaceDefault={draft.voiceDefault}
          onMine={(v) => patch("voiceMine", v)}
          onDefault={(v) => patch("voiceDefault", v)}
          canEditOwn={can.can_edit_own_voice}
          canEditDefault={can.can_edit_workspace_voice}
        />

        <Section id="bp-keywords" title="Keywords" hint="The one list. Trends watch for these, and Auto comments reply on posts that mention them.">
          <ChipInput ariaLabel="Keywords" disabled={!canEdit} values={draft.keywords} onChange={(keywords) => patch("keywords", keywords)} placeholder="Type a keyword and press Enter, e.g. AI SDR, outbound sales" max={300} maxLength={200} />
          <p className="text-xs text-muted-foreground">{draft.keywords.length} keyword{draft.keywords.length === 1 ? "" : "s"}. Paste a comma separated list to add several.</p>
        </Section>

        <Section id="bp-red-lines" title="Red lines" hint="What nobody may say for you. The reply bot and content automation never use these words, never make these claims and never bring up these topics. A bot can add more but never remove them.">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Words never to use">
              <ChipInput ariaLabel="Words never to use" disabled={!canEdit} values={draft.red_lines.forbidden_words} onChange={(forbidden_words) => patch("red_lines", { ...draft.red_lines, forbidden_words })} placeholder="game-changer" max={50} maxLength={160} />
            </Field>
            <Field label="Claims never to make">
              <ChipInput ariaLabel="Claims never to make" disabled={!canEdit} values={draft.red_lines.forbidden_claims} onChange={(forbidden_claims) => patch("red_lines", { ...draft.red_lines, forbidden_claims })} placeholder="guaranteed ROI" max={50} maxLength={160} />
            </Field>
            <Field label="Topics never to discuss">
              <ChipInput ariaLabel="Topics never to discuss" disabled={!canEdit} values={draft.red_lines.forbidden_topics} onChange={(forbidden_topics) => patch("red_lines", { ...draft.red_lines, forbidden_topics })} placeholder="competitor pricing" max={50} maxLength={160} />
            </Field>
          </div>
        </Section>

        <Section id="bp-how-we-sell" title="How we sell" hint="Your sales process in a few sentences: the steps, who joins which call, what happens after a meeting is booked.">
          <Field id="bp-how-we-sell-text" label="Our process">
            <Textarea id="bp-how-we-sell-text" rows={4} maxLength={2000} readOnly={!canEdit} value={draft.how_we_sell.how_we_sell} onChange={(e) => patch("how_we_sell", { ...draft.how_we_sell, how_we_sell: e.target.value })} placeholder="e.g. A short intro call to check fit, a pilot month, then a quarterly plan" className="resize-none text-sm" />
          </Field>
          <div className="flex items-start justify-between gap-4 rounded-lg bg-muted/40 px-3.5 py-3">
            <div className="space-y-0.5">
              <Label htmlFor="bp-good-fit" className="text-sm">Offer meetings only to good fits</Label>
              <p className="text-xs text-muted-foreground">When on, the booking bot does not offer a meeting to a lead that matches none of your audience segments: a person decides. A lead nothing is known about is never held back. Off by default.</p>
            </div>
            <Switch id="bp-good-fit" disabled={!canEdit} checked={draft.how_we_sell.meetings_good_fit_only} onCheckedChange={(v) => patch("how_we_sell", { ...draft.how_we_sell, meetings_good_fit_only: v })} />
          </div>
          <p className="text-xs text-muted-foreground">
            Meeting types per segment are set in <Link to="/calendar?tab=settings" className="text-primary hover:underline">Calendar settings</Link>.
          </p>
        </Section>
      </div>

      <WhereUsed entries={whereUsed} id="where-used" className="2xl:sticky 2xl:top-6 2xl:max-h-[calc(100svh-3rem)] 2xl:self-start 2xl:overflow-y-auto" />

      <div className="2xl:col-span-2">
        <SetupSaveBar
          dirty={dirty.length > 0}
          saving={saving}
          onSave={save}
          onDiscard={() => base && setDraft(base)}
          message={`Unsaved changes to ${dirty.map((a) => AREA_LABEL[a].toLowerCase()).join(", ")}.`}
          saveLabel="Save changes"
        />
      </div>

      <VersionsDialog open={history} onOpenChange={setHistory} revision={view.revision} canRestore={canEdit} onRestored={adopt} />
    </div>
  );
}

function ProfileSkeleton() {
  return (
    <div className="grid w-full gap-6 2xl:grid-cols-[minmax(0,1fr)_19rem]" aria-busy="true" aria-label="Loading the business profile">
      <div className="space-y-5">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-52 w-full rounded-xl" />
        <Skeleton className="h-72 w-full rounded-xl" />
        <Skeleton className="h-52 w-full rounded-xl" />
      </div>
      <Skeleton className="hidden h-96 w-full rounded-xl 2xl:block" />
    </div>
  );
}
