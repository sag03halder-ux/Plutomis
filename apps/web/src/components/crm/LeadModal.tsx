"use client";

/**
 * The modal that opens when a row of the Outreach view is clicked: everything about the person in one place.
 *
 *   Outreach  one block per lead (campaign, lead sheet, status, messages, dates, waiting days, activity, conversation, score, notes)
 *   CRM       owner, tags and custom properties (editable), company, deals and the timeline (tasks link to leads, so they are a tab of each lead)
 *   Profile   LinkedIn data, email, location, identifiers
 *   Actions   Ignore / Stop ignoring, Delete lead (workspace owner), each behind a confirmation
 * The sections themselves live in PersonRecordSections, which the full-record page (/crm/people/:id) renders too.
 *
 * The lead sections reuse components/leads/lead-detail-parts.tsx (shared with the lead drawer) and the CRM section reuses
 * PersonDetailsFields (shared with the person page). A lead without a person record ("No profile") opens the same modal with
 * the lead data; its CRM section explains that nothing is editable yet.
 */

import { useRegisterCopilotEntity } from "@/components/copilot/CopilotProvider";
import { useEffect, useMemo, useRef } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, ExternalLink, Unlink } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import StatusPill from "@/components/leads/StatusPill";
import { useLeadRecord } from "@/components/leads/lead-detail-parts";
import { PersonRecordSections } from "@/components/crm/PersonRecordSections";
import { initials } from "@/components/crm/crm-format";
import {
  MODAL_SECTIONS,
  assembleHeader,
  assembleLeadBlocks,
  isTypingTarget,
  leadActionsFor,
  neighbourRow,
  visibleSections,
  type ModalSectionId,
} from "@/components/crm/lead-modal-model";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type PersonRow } from "@/lib/api/crm-api";
import { SCORE_MAX, resolveGrade } from "@/lib/lead-score";
import { queryKeys } from "@/lib/query";
import { useWorkspaceRole } from "@/hooks/useCrm";

interface Props {
  /** The row to show, or null for closed. */
  row: PersonRow | null;
  /** The rows of the table, for the previous and next buttons and the arrow keys. */
  rows: PersonRow[];
  /** Matching rows in all, when the server said (the table may show fewer until "Load more"). */
  total?: number | null;
  hasMore?: boolean;
  onClose: () => void;
  onNavigate: (row: PersonRow) => void;
}

export function LeadModal({ row, rows, total, hasMore, onClose, onNavigate }: Props) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const { role, canWrite } = useWorkspaceRole();
  const rowId = row?.id ?? null;
  const prev = neighbourRow(rows, rowId, -1);
  const next = neighbourRow(rows, rowId, 1);
  const index = rowId ? rows.findIndex((r) => r.id === rowId) : -1;

  // j / k and the arrow keys move through the table while the modal is open. They never fire while typing, in a menu, or over a confirmation.
  useEffect(() => {
    if (!rowId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (isTypingTarget(e.target) || document.querySelector("[role=alertdialog],[role=menu],[role=listbox]")) return;
      const target = e.key === "ArrowDown" || e.key === "j" ? next : e.key === "ArrowUp" || e.key === "k" ? prev : undefined;
      if (target === undefined) return;
      e.preventDefault();
      if (target) onNavigate(target);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rowId, next, prev, onNavigate]);

  // A new person starts at the top.
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [rowId]);

  if (!row) return null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="flex max-h-[90vh] w-full max-w-4xl flex-col gap-0 overflow-hidden p-0 max-sm:h-[100dvh] max-sm:max-h-none max-sm:max-w-none max-sm:rounded-none"
        aria-describedby="lead-modal-description"
        data-testid="lead-modal"
      >
        <ModalBody key={row.id} row={row} bodyRef={bodyRef} role={role} canWrite={canWrite} position={index >= 0 ? { index, count: Math.max(total ?? 0, rows.length), hasMore: total == null && !!hasMore } : null} onPrev={prev ? () => onNavigate(prev) : undefined} onNext={next ? () => onNavigate(next) : undefined} />
      </DialogContent>
    </Dialog>
  );
}

function ModalBody({ row, bodyRef, role, canWrite, position, onPrev, onNext }: { row: PersonRow; bodyRef: React.RefObject<HTMLDivElement>; role: string | null; canWrite: boolean; position: { index: number; count: number; hasMore: boolean } | null; onPrev?: () => void; onNext?: () => void }) {
  const { workspaceId } = useWorkspace();
  const personId = row.unlinked ? null : row.id;
  const person = useQuery({
    queryKey: queryKeys.crm.person(workspaceId, personId ?? ""),
    queryFn: ({ signal }) => crmApi.getPerson(personId as string, signal),
    enabled: !!workspaceId && !!personId,
  });
  const blocks = useMemo(() => assembleLeadBlocks(row), [row]);
  // Pluto is told which record is open (a lead, or the person when there is no lead yet), never what is written on the page
  const openLeadId = blocks[0]?.lead?.id ?? null;
  useRegisterCopilotEntity(openLeadId ? { type: "lead", id: openLeadId } : personId ? { type: "person", id: personId } : null);
  const actions = leadActionsFor(role, canWrite);
  const header = assembleHeader(row, person.data);
  const sections = visibleSections(row, actions.ignore);
  const primary = useLeadRecord(blocks[0]?.lead ?? null);

  const go = (id: ModalSectionId) => bodyRef.current?.querySelector(`#lead-modal-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const shownScore = primary.score?.total_score ?? blocks[0]?.score;

  return (
    <>
      {/* Sticky header: it is outside the scrolling body */}
      <div className="shrink-0 space-y-3 border-b px-4 pb-3 pt-4 pr-12 sm:px-6 sm:pt-5">
        <div className="flex items-start gap-3 sm:gap-4">
          <Avatar className="size-12 shrink-0 sm:size-14">
            {header.avatarUrl && <AvatarImage src={header.avatarUrl} alt="" />}
            <AvatarFallback>{initials(header.name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <DialogTitle className="truncate text-lg sm:text-xl">{header.name}</DialogTitle>
              {header.noProfile && (
                <Badge variant="outline" className="shrink-0 gap-1 text-[11px] font-normal text-muted-foreground" title="This lead has no LinkedIn id or email to build a profile from">
                  <Unlink className="size-3" /> No profile
                </Badge>
              )}
            </div>
            <DialogDescription id="lead-modal-description" className="line-clamp-2">{header.subtitle || "No headline"}</DialogDescription>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {row.outreach && <StatusPill status={row.outreach.status} />}
          {typeof shownScore === "number" && (
            <Badge variant="outline" className="text-xs">Score {Math.round(shownScore)}/{SCORE_MAX} · {resolveGrade(primary.score?.score_grade ?? blocks[0]?.grade, Number(shownScore)).label}</Badge>
          )}
          {header.linkedinUrl && (
            <Button asChild variant="outline" size="sm" className="h-8">
              <a href={header.linkedinUrl} target="_blank" rel="noopener noreferrer"><ExternalLink /> LinkedIn</a>
            </Button>
          )}
          {header.recordPath && (
            <Button asChild variant="outline" size="sm" className="h-8">
              <Link to={header.recordPath}>Open full record</Link>
            </Button>
          )}
          <div className="ml-auto flex items-center gap-1">
            {position && (
              <span className="mr-1 hidden text-xs tabular-nums text-muted-foreground sm:inline" aria-live="polite">
                {position.index + 1} of {position.count.toLocaleString()}{position.hasMore ? "+" : ""}
              </span>
            )}
            <Button variant="ghost" size="icon" className="size-8" aria-label="Previous person (k)" title="Previous person (k or up arrow)" disabled={!onPrev} onClick={onPrev}><ChevronUp /></Button>
            <Button variant="ghost" size="icon" className="size-8" aria-label="Next person (j)" title="Next person (j or down arrow)" disabled={!onNext} onClick={onNext}><ChevronDown /></Button>
          </div>
        </div>
        <nav aria-label="Sections" className="-mb-1 flex gap-1 overflow-x-auto">
          {MODAL_SECTIONS.filter((s) => sections.includes(s.id)).map((s) => (
            <button key={s.id} type="button" onClick={() => go(s.id)} className="shrink-0 rounded-full px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {s.label}
            </button>
          ))}
        </nav>
      </div>

      <div ref={bodyRef} className="min-h-0 flex-1 space-y-8 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6" data-testid="lead-modal-body">
        <PersonRecordSections row={row} person={person} header={header} role={role} canWrite={canWrite} primary={primary} />
      </div>
    </>
  );
}
