import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, ExternalLink, Loader2, Trash2, Undo2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ds";
import { IntroPathCard } from "@/components/crm/IntroPathCard";
import { formatDay } from "@/components/crm/crm-format";
import { ColdOutreachChip, ContactMethodChip, SectorChips, StageChips, TypeChip, UnverifiedBadge } from "@/components/funds/FundBadges";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { Target, TargetPatch, TargetStage } from "@/lib/api/funding-raise-api";
import { chequeText, fundTypeLabel } from "@/lib/fundraising";
import { ALL_STAGES, NEXT_STAGE, PASS_REASON_LABEL, TARGET_STAGE_LABEL } from "@/lib/funding-raise";
import { DeckShare } from "./DeckShare";
import { useFundPeople } from "./raise-hooks";
import { TierBadge } from "./TierBadge";

const NOTES_MAX = 2000;

/**
 * One investor of the pipeline, in the order a founder works it: where they are and the one step forward, notes, sharing the deck, the intro path, then
 * why they matched and the fund's facts. Removing them is last, behind a confirmation.
 */
export function InvestorDrawer({ target, open, canWrite, saving, onOpenChange, onMove, onPatch, onUndo, onRemove }: {
  target: Target | null;
  open: boolean;
  canWrite: boolean;
  saving: boolean;
  onOpenChange: (open: boolean) => void;
  onMove: (t: Target, stage: TargetStage) => void;
  onPatch: (t: Target, patch: TargetPatch, success?: string) => void;
  onUndo: (t: Target) => void;
  onRemove: (t: Target) => void | Promise<void>;
}) {
  const [notes, setNotes] = useState(target?.notes ?? "");
  useEffect(() => { setNotes(target?.notes ?? ""); }, [target?.id, target?.notes]);
  const notesDirty = !!target && notes !== (target.notes ?? "");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const people = useFundPeople(target?.fund.id, open && !!target && target.people.saved > 0);
  const [personId, setPersonId] = useState<string | null>(null);
  const leadId = personId ?? people.data?.[0]?.lead_id ?? null;
  const next = target ? NEXT_STAGE[target.stage] : undefined;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-lg" data-testid="investor-drawer">
        {!target ? (
          <SheetHeader>
            <SheetTitle>Investor not found</SheetTitle>
            <SheetDescription>This investor is no longer in your pipeline.</SheetDescription>
          </SheetHeader>
        ) : (
          <>
            <SheetHeader>
              <SheetTitle className="flex flex-wrap items-center gap-2 pr-8">{target.fund.name}{target.snapshot?.tier && target.snapshot.score !== null && <TierBadge tier={target.snapshot.tier} score={target.snapshot.score} />}</SheetTitle>
              <SheetDescription>{fundTypeLabel(target.fund.fund_type)}, {target.fund.country}. Added {formatDay(target.created_at)}.</SheetDescription>
            </SheetHeader>
            <div className="space-y-5 pb-6 pt-4">
              <section aria-label="Stage" className="space-y-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-0 flex-1 basis-48 space-y-1.5">
                    <Label htmlFor="drawer-stage">Stage</Label>
                    <Select value={target.stage} onValueChange={(v) => { const s = v as TargetStage; if (s !== target.stage) onMove(target, s); }} disabled={!canWrite || saving}>
                      <SelectTrigger id="drawer-stage" className="max-sm:h-11"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {ALL_STAGES.map((s) => <SelectItem key={s} value={s}>{TARGET_STAGE_LABEL[s]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  {canWrite && next && (
                    <Button type="button" className="max-sm:h-11 max-sm:w-full" disabled={saving} onClick={() => onMove(target, next)} data-testid="drawer-next-stage">
                      Mark {TARGET_STAGE_LABEL[next].toLowerCase()} <ArrowRight aria-hidden />
                    </Button>
                  )}
                  {saving && <Loader2 className="mb-2.5 animate-spin text-muted-foreground" aria-label="Saving" />}
                </div>
                <p className="text-xs text-muted-foreground">
                  You set the stage. It also moves forward by itself when people you saved from this fund are contacted or reply.
                  {target.people.saved > 0 ? ` You saved ${target.people.saved} ${target.people.saved === 1 ? "person" : "people"} from this fund: ${target.people.contacted} contacted, ${target.people.replied} replied.` : ""}
                </p>
                {canWrite && (
                  <Button type="button" variant="ghost" size="sm" className="h-auto gap-1 p-0 text-xs max-sm:min-h-11" onClick={() => onUndo(target)} disabled={saving}><Undo2 aria-hidden /> Undo the latest stage mark</Button>
                )}
                {target.stage === "passed" && (
                  <p className="text-sm" data-testid="pass-reason">
                    Passed{target.pass_reason ? `: ${PASS_REASON_LABEL[target.pass_reason]}` : ". No reason saved."}
                    {canWrite && <Button type="button" variant="link" size="sm" className="ml-2 h-auto p-0" onClick={() => onMove(target, "passed")}>Change reason</Button>}
                  </p>
                )}
                <div className="flex items-center gap-3 max-sm:min-h-11">
                  <Switch id="drawer-warm" checked={target.warm_intro_asked} disabled={!canWrite || saving} onCheckedChange={(v) => onPatch(target, { warm_intro_asked: v }, v ? "Marked as warm intro asked" : undefined)} />
                  <Label htmlFor="drawer-warm" className="text-sm">Warm intro asked</Label>
                </div>
              </section>
              <section className="space-y-1.5">
                <Label htmlFor="drawer-notes">Notes</Label>
                <Textarea id="drawer-notes" rows={4} maxLength={NOTES_MAX} value={notes} onChange={(e) => setNotes(e.target.value)} readOnly={!canWrite} placeholder={canWrite ? "Who you spoke to, what they said, the next step" : "No notes"} />
                {canWrite && (
                  <div className="flex items-center gap-2">
                    <Button type="button" size="sm" disabled={!notesDirty || saving} onClick={() => onPatch(target, { notes: notes.trim() || null }, "Notes saved")} className="max-sm:h-11">Save notes</Button>
                    {notesDirty && <span className="text-xs text-muted-foreground">Unsaved notes</span>}
                  </div>
                )}
              </section>
              <DeckShare targetId={target.id} canWrite={canWrite} />
              {target.people.saved === 0 ? (
                <section aria-label="Intro path" className="rounded-lg border border-dashed p-3 text-sm" data-testid="intro-needs-lead">
                  <p className="font-medium">Intro path</p>
                  <p className="mt-1 text-muted-foreground">An intro path needs a person at this fund. Open the fund page and save its people as a list, then it can show who in your network could introduce you.</p>
                </section>
              ) : people.isLoading ? (
                <p className="text-sm text-muted-foreground" aria-busy="true">Looking for intro paths...</p>
              ) : people.isError ? (
                <p className="text-sm text-destructive" role="alert">Could not load the people saved from this fund. <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => people.refetch()}>Try again</Button></p>
              ) : leadId ? (
                <div className="space-y-2">
                  {(people.data?.length ?? 0) > 1 && (
                    <div className="space-y-1.5">
                      <Label htmlFor="drawer-person">Intro path to</Label>
                      <Select value={leadId} onValueChange={setPersonId}>
                        <SelectTrigger id="drawer-person" className="max-sm:h-11"><SelectValue /></SelectTrigger>
                        <SelectContent>{people.data!.map((p) => <SelectItem key={p.lead_id} value={p.lead_id}>{p.name}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                  )}
                  <IntroPathCard leadId={leadId} canWrite={canWrite} />
                </div>
              ) : null}
              <section aria-label="Why they matched" className="space-y-2 rounded-lg border p-3" data-testid="drawer-snapshot">
                <h3 className="text-sm font-medium">Why they matched</h3>
                {target.snapshot ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2">{target.snapshot.tier && target.snapshot.score !== null && <TierBadge tier={target.snapshot.tier} score={target.snapshot.score} />}{target.snapshot.signals_used && <span className="text-xs text-muted-foreground">Based on {target.snapshot.signals_used} signals</span>}</div>
                    <ul className="list-disc space-y-1 pl-5 text-sm">{target.snapshot.reasons.length === 0 ? <li className="list-none text-muted-foreground">No reasons were saved.</li> : target.snapshot.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                    {target.snapshot.warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm">{target.snapshot.warnings.map((w) => <li key={w}><span className="font-medium">Heads up: </span>{w}</li>)}</ul>}
                    <p className="text-xs text-muted-foreground">Saved on the day you added them. It does not change when the directory does.</p>
                  </>
                ) : <p className="text-sm text-muted-foreground">No match was saved for this investor. They were added before your raise profile existed.</p>}
              </section>
              <section aria-label="Fund" className="space-y-2">
                <h3 className="text-sm font-medium">About the fund</h3>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <TypeChip type={target.fund.fund_type} label={fundTypeLabel(target.fund.fund_type)} />
                  {!target.fund.verified && <UnverifiedBadge />}
                  <StageChips items={target.fund.stages} max={4} />
                  <SectorChips items={target.fund.sectors} max={4} />
                  {target.fund.cold_outreach && <ColdOutreachChip value={target.fund.cold_outreach} />}
                  {target.fund.contact_method && <ContactMethodChip method={target.fund.contact_method} />}
                </div>
                <p className="text-sm text-muted-foreground">{chequeText(target.fund.cheque_min_usd, target.fund.cheque_max_usd) ? `Cheque ${chequeText(target.fund.cheque_min_usd, target.fund.cheque_max_usd)}` : "Cheque not stated"}</p>
                <Link to={`/funds/${target.fund.slug}`} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">Open the fund page <ExternalLink className="size-3" aria-hidden /></Link>
              </section>
              {canWrite && (
                <div className="border-t pt-4">
                  <Button type="button" variant="ghost" className="w-full text-destructive hover:text-destructive sm:w-auto max-sm:h-11" onClick={() => setConfirmRemove(true)}><Trash2 aria-hidden /> Remove from pipeline</Button>
                </div>
              )}
            </div>
          </>
        )}
      </SheetContent>
      {target && (
        <ConfirmDialog
          open={confirmRemove}
          onOpenChange={setConfirmRemove}
          title={`Remove ${target.fund.name} from your pipeline?`}
          description="Their stage marks and notes are deleted. People you saved from this fund are not touched."
          confirmLabel="Remove"
          destructive
          onConfirm={async () => { await onRemove(target); setConfirmRemove(false); }}
        />
      )}
    </Sheet>
  );
}
