"use client";

import { safeLinkedInUrl } from "@/lib/safe-link";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, ExternalLink, MessageSquare } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { daysSince, leadSummary } from "@/lib/lead-status";
import StatusPill from "@/components/leads/StatusPill";
import LeadAvatar from "@/components/leads/LeadAvatar";
import { GRADE_CHIP } from "@/components/leads/lead-tones";
import { InlineNotice } from "@/components/campaigns/targeting/InlineNotice";
import { cn } from "@/lib/utils";
import {
  LeadConversation,
  LeadFacts,
  LeadNotes,
  LeadOutreachFacts,
  LeadProfileDetails,
  LeadScoreDetails,
  LeadTimeline,
  useLeadRecord,
  type Lead,
} from "@/components/leads/lead-detail-parts";
import { SCORE_MAX, resolveGrade } from "@/lib/lead-score";

interface Props {
  /** The lead to show. Pass the row you already have so the drawer opens instantly; the full record is fetched on top. */
  lead: Lead | null;
  onClose: () => void;
  /** Called after the notes were saved, so the list can show them without a reload. */
  onNotesSaved?: (leadId: string, notes: string) => void;
}

export default function LeadDetailsDrawer({ lead: initial, onClose, onNotesSaved }: Props) {
  const leadId: string | null = initial?.id ?? null;
  const { lead, fullLoaded, loadError, campaign, sheetName, score } = useLeadRecord(initial);
  const [tab, setTab] = useState("overview");

  // A different lead (or closing) starts on the overview.
  useEffect(() => {
    setTab("overview");
  }, [leadId]);

  const open = !!initial;
  const waitingDays = lead?.status === "connection_sent" ? daysSince(lead?.sent_date) : null;

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className="w-full overflow-y-auto p-0 sm:max-w-lg">
        {lead && (
          <>
            <SheetHeader className="space-y-0 border-b bg-muted/30 p-4 pb-4 pr-12 text-left sm:p-5 sm:pr-12">
              <div className="flex items-start gap-3.5">
                <LeadAvatar name={lead.name || "Unknown"} src={lead.profile_picture_url} className="size-14 text-base" />
                <div className="min-w-0 flex-1">
                  <SheetTitle className="truncate text-lg leading-6">{lead.name || "Unknown"}</SheetTitle>
                  <SheetDescription className="mt-0.5 line-clamp-2 text-sm">
                    {[lead.headline || lead.occupation, lead.current_company].filter(Boolean).join(" · ") || "No headline"}
                  </SheetDescription>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-3">
                <StatusPill status={lead.status} />
                {typeof (score?.total_score ?? lead.total_score) === "number" && (
                  <span className={cn("inline-flex h-5 items-center rounded-full px-2 text-xs font-medium tabular-nums", GRADE_CHIP[resolveGrade(score?.score_grade ?? lead.score_grade, Number(score?.total_score ?? lead.total_score)).key])}>
                    Score {Math.round(score?.total_score ?? lead.total_score)}/{SCORE_MAX} · {resolveGrade(score?.score_grade ?? lead.score_grade, Number(score?.total_score ?? lead.total_score)).label}
                  </span>
                )}
                {lead.is_open_profile && <Badge variant="outline" className="h-5 rounded-full text-xs font-medium">Open profile</Badge>}
                {waitingDays !== null && <span className="text-xs text-muted-foreground">waiting {waitingDays} day{waitingDays === 1 ? "" : "s"}</span>}
              </div>
              <p className="pt-3 text-sm text-foreground/90">{leadSummary(lead)}</p>
              {lead.error_message && lead.status !== "failed" && (
                <p className="flex items-start gap-1.5 pt-2 text-xs text-danger-fg"><AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />{lead.error_message}</p>
              )}
              {(lead.profile_url || lead.chat_id) && (
                <div className="flex flex-wrap gap-2 pt-3">
                  {safeLinkedInUrl(lead.profile_url) && (
                    <Button asChild variant="outline" size="sm" className="max-sm:h-11">
                      <a href={safeLinkedInUrl(lead.profile_url) ?? undefined} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden />LinkedIn profile</a>
                    </Button>
                  )}
                  {lead.chat_id && (
                    <Button asChild variant="outline" size="sm" className="max-sm:h-11">
                      <Link to="/inbox"><MessageSquare aria-hidden />Open inbox</Link>
                    </Button>
                  )}
                </div>
              )}
            </SheetHeader>

            {loadError && (
              <InlineNotice tone="warning" className="mx-4 mt-4 sm:mx-5">
                {loadError}. Showing what the list already had.
              </InlineNotice>
            )}

            <Tabs value={tab} onValueChange={setTab} className="px-4 pb-8 pt-4 sm:px-5">
              <TabsList className="grid h-auto w-full grid-cols-4 max-sm:[&>button]:min-h-11">
                <TabsTrigger value="overview">Overview</TabsTrigger>
                <TabsTrigger value="activity">Activity</TabsTrigger>
                <TabsTrigger value="messages">Messages</TabsTrigger>
                <TabsTrigger value="profile">Profile</TabsTrigger>
              </TabsList>

              {/* ---- Overview ---- */}
              {/* kept mounted so notes typed but not yet saved survive a switch of tab */}
              <TabsContent value="overview" forceMount className="space-y-5 pt-3 data-[state=inactive]:hidden">
                <LeadFacts lead={lead} campaign={campaign} sheetName={sheetName} />

                {score && <LeadScoreDetails score={score} />}

                <LeadNotes lead={lead} fullLoaded={fullLoaded} onSaved={onNotesSaved} />
              </TabsContent>

              {/* ---- Activity ---- */}
              <TabsContent value="activity" className="space-y-5 pt-3">
                <LeadTimeline lead={lead} />
                <LeadOutreachFacts lead={lead} campaign={campaign} fullLoaded={fullLoaded} />
              </TabsContent>

              {/* ---- Messages ---- */}
              <TabsContent value="messages" className="pt-3">
                <LeadConversation lead={lead} active={tab === "messages"} />
              </TabsContent>

              {/* ---- Profile ---- */}
              <TabsContent value="profile" className="pt-3">
                <LeadProfileDetails lead={lead} fullLoaded={fullLoaded} loadError={loadError} />
              </TabsContent>
            </Tabs>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
