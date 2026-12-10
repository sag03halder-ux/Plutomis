/**
 * Outreach for a job: candidates are the leads of the job's own list, so a sequence is an ordinary campaign on that list (connection request, message,
 * InMail, email, Xupy follow-ups) with every daily cap and working hour of the account unchanged. Nothing starts until the person presses Start in the
 * campaign. Replies land in the Inbox and move the candidate to Replied by themselves.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { CalendarClock, Inbox, ListChecks, Mail, MessageSquare, Send, Sparkles } from "lucide-react";
import { CreateCampaignModal } from "@/components/campaigns/CreateCampaignModal";
import { SectionCard } from "@/components/ds";
import { Button } from "@/components/ui/button";
import type { Job } from "@/lib/api/recruit-api";
import { SEARCH_LABEL } from "@/lib/recruit";
import { useRecruitAccounts } from "./recruit-hooks";

function Item({ icon: Icon, title, children }: { icon: typeof Send; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div><p className="text-sm font-medium">{title}</p><p className="text-sm text-muted-foreground">{children}</p></div>
    </li>
  );
}

export function OutreachPanel({ job, canWrite }: { job: Job; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  const accounts = useRecruitAccounts();
  const account = accounts.data?.find((a) => a.id === job.linkedin_account_id) ?? null;
  const inmail = account?.type === "recruiter" ? `Recruiter InMail${account.inmail_balance != null ? `, ${account.inmail_balance} credits left on this account` : ""}` : account?.type === "sales_navigator" ? `Sales Navigator InMail${account.inmail_balance != null ? `, ${account.inmail_balance} credits left` : ""}` : null;

  return (
    <div className="space-y-6">
      <SectionCard
        title="Reach your candidates"
        description="Sequences run on this job's own list, so everything a campaign can do works here, with your account's daily limits and working hours."
        actions={canWrite && job.lead_sheet_id ? <Button onClick={() => setOpen(true)} className="max-sm:h-11"><Send aria-hidden /> Start a sequence</Button> : undefined}
      >
        <ul className="space-y-4">
          <Item icon={ListChecks} title="The job's list">
            {job.total === 1 ? "1 candidate is" : `${job.total} candidates are`} on it. People you add later join any sequence already running on it.{" "}
            {job.lead_sheet_id && <Link className="underline underline-offset-2" to={`/lists/${job.lead_sheet_id}`}>Open the list</Link>}
          </Item>
          <Item icon={MessageSquare} title="Connection request and messages">Personalised with their name, title and company. Templates live in the <Link className="underline underline-offset-2" to="/templates">Message library</Link>.</Item>
          {inmail && <Item icon={Mail} title="InMail">{inmail}. InMail steps only go to people LinkedIn allows.</Item>}
          {!inmail && account && <Item icon={Mail} title="InMail">{SEARCH_LABEL[account.type]} accounts send InMail only to open profiles. A Recruiter or Sales Navigator seat sends more.</Item>}
          <Item icon={Sparkles} title="Xupy follow-ups">Follow-ups written by AI from your docs, one per candidate, with your goal for each step.</Item>
          <Item icon={Inbox} title="Replies">Land in the Inbox. The candidate moves to Replied here by themselves; the reply bot can answer if you turn it on.</Item>
          <Item icon={CalendarClock} title="Interviews">Open a candidate and create an interview link from your booking page{job.meeting_type_id ? "" : " (choose a meeting type in the job's details)"}.</Item>
        </ul>
        <p className="mt-4 text-xs text-muted-foreground">Nothing is sent until you press Start in the campaign. Daily caps, working hours and message checks are the same as for every other campaign.</p>
      </SectionCard>
      {open && job.lead_sheet_id && (
        <CreateCampaignModal isOpen onClose={() => setOpen(false)} initialLeadSheetId={job.lead_sheet_id} initialName={`${job.title} outreach`.slice(0, 100)} />
      )}
    </div>
  );
}
