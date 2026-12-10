/**
 * Try your bot (Bot page, Advanced): write as a pretend lead and see what the bot would do, with sources, checks and state. Nothing is sent and
 * nothing is saved to your leads. Below the chat: the person's own saved conversations (optional). The platform's own checks are not here:
 * they run by themselves and are never shown as a test.
 */
import { useState } from "react";
import { BotIcon, CalendarClockIcon, FlaskConicalIcon, PlayIcon, RotateCcwIcon, SendIcon, Trash2Icon, UserIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAutopilotGate, useSandboxActions, useSandboxCases, useSandboxTurn } from "@/hooks/useBotQueue";
import type { CaseExpect, Outcome, SandboxMessage, SandboxState, SandboxTurn, SuiteResult } from "@/lib/api/bot-api";
import { SANDBOX_SCENARIOS, SANDBOX_SCHEDULING_SCENARIOS } from "@/lib/bot-queue";
import { cn } from "@/lib/utils";
import { Section } from "./BotBits";
import { TurnInspector } from "./TurnInspector";

type Line = SandboxMessage & { turn?: SandboxTurn };

export function SandboxPanel({ campaignId, canRun, canEditCases }: { campaignId: string | null; canRun: boolean; canEditCases: boolean }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [state, setState] = useState<SandboxState | null>(null);
  const [text, setText] = useState("");
  // the saved settings (Save makes them live, so saved and live are the same)
  const use = "published" as const;
  const [leadName, setLeadName] = useState("Alex Test");
  const [leadHeadline, setLeadHeadline] = useState("Head of Operations");
  const [leadLocation, setLeadLocation] = useState("Berlin, Germany");
  const [leadIndustry, setLeadIndustry] = useState("");
  const [schedMode, setSchedMode] = useState<"simulated" | "workspace">("simulated");
  const turn = useSandboxTurn();
  const last = [...lines].reverse().find((l) => l.turn)?.turn ?? null;
  // the Autopilot verdict of a test turn is shown only where the Autopilot engine exists for the workspace
  const apEngine = !!useAutopilotGate(campaignId).data?.gate.engines?.autopilot;

  const send = (message: string) => {
    const body = message.trim();
    if (!body || !canRun || turn.isPending) return;
    const next: Line[] = [...lines, { from: "lead", text: body }];
    setLines(next);
    setText("");
    turn.mutate(
      { campaign_id: campaignId, use, lead: { name: leadName, headline: leadHeadline, location: leadLocation || null, industry: leadIndustry || null }, scheduling_mode: schedMode, messages: next.map(({ from, text: t, attachment_only }) => ({ from, text: t, attachment_only })), state },
      {
        onSuccess: (res) => {
          setState(res.next_state);
          setLines((cur) => {
            const reply = res.draft?.text ?? res.handoff?.suggestedReply ?? null;
            return [...cur, { from: "bot", text: reply ?? "", turn: res }];
          });
        },
        onError: () => setLines(lines),
      },
    );
  };
  const reset = () => {
    setLines([]);
    setState(null);
  };

  return (
    <div className="space-y-6">
      <Alert>
        <FlaskConicalIcon className="size-4" />
        <AlertDescription>Nothing is sent and nothing is saved to your leads. The bot uses your saved settings and your real knowledge.</AlertDescription>
      </Alert>

      <Section
        title="Chat as a lead"
        description="Pick a pretend lead message or type your own. The panel on the right shows why the bot did what it did."
        aside={
          <Button variant="outline" size="sm" onClick={reset} disabled={lines.length === 0}><RotateCcwIcon /> Start over</Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1.5"><Label htmlFor="sandbox-name">Pretend lead name</Label><Input id="sandbox-name" value={leadName} maxLength={120} onChange={(e) => setLeadName(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="sandbox-headline">Headline</Label><Input id="sandbox-headline" value={leadHeadline} maxLength={200} onChange={(e) => setLeadHeadline(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="sandbox-location">Location on the profile</Label><Input id="sandbox-location" value={leadLocation} maxLength={200} onChange={(e) => setLeadLocation(e.target.value)} placeholder="Used for the time zone" /></div>
          <div className="space-y-1.5"><Label htmlFor="sandbox-industry">Industry on the profile</Label><Input id="sandbox-industry" value={leadIndustry} maxLength={200} onChange={(e) => setLeadIndustry(e.target.value)} placeholder="Used to match your audience segments" /></div>
        </div>
        <div className="flex flex-wrap gap-1.5" aria-label="Pretend messages">
          {SANDBOX_SCENARIOS.map((s) => (
            <Button key={s.label} type="button" size="sm" variant="outline" disabled={!canRun || turn.isPending} onClick={() => send(s.text)}>{s.label}</Button>
          ))}
        </div>
        <div className="space-y-1.5 rounded-lg border border-dashed p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-sm font-medium"><CalendarClockIcon className="size-4 text-primary" aria-hidden /> Booking a meeting</p>
            <div className="flex items-center gap-2">
              <Label htmlFor="sandbox-calendar" className="sr-only">Calendar to use</Label>
              <Select value={schedMode} onValueChange={(v) => { setSchedMode(v as "simulated" | "workspace"); reset(); }}>
                <SelectTrigger id="sandbox-calendar" className="w-56"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="simulated">A simulated calendar</SelectItem>
                  <SelectItem value="workspace">My default meeting type</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">Play the steps in order. The panel shows the email state and what the bot looked up. Nothing is booked, whichever calendar you pick.</p>
          <div className="flex flex-wrap gap-1.5" aria-label="Pretend scheduling messages">
            {SANDBOX_SCHEDULING_SCENARIOS.map((s) => (
              <Button key={s.label} type="button" size="sm" variant="outline" disabled={!canRun || turn.isPending} onClick={() => send(s.text)}>{s.label}</Button>
            ))}
          </div>
        </div>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="flex min-h-[18rem] flex-col gap-3">
            <div className="flex-1 space-y-3 rounded-lg border bg-muted/20 p-3" aria-live="polite">
              {lines.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">Pick a pretend lead message or type one to start.</p>}
              {lines.map((l, i) => (
                <div key={i} className={cn("flex gap-2", l.from === "bot" && "flex-row-reverse")}>
                  {l.from === "lead" ? <UserIcon className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden /> : <BotIcon className="mt-1 size-4 shrink-0 text-primary" aria-hidden />}
                  <p className={cn("max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm", l.from === "lead" ? "bg-card border" : "border border-primary/30 bg-primary/5")}>
                    {l.from === "bot" && !l.text ? <em className="text-muted-foreground">{l.turn ? (l.turn.decision === "handoff" ? "Hands to a person, no reply." : l.turn.decision === "stop" ? "Stops. Adds the person to the do not contact list." : "Stays silent.") : ""}</em> : l.text}
                  </p>
                </div>
              ))}
              {turn.isPending && <Skeleton className="ml-auto h-10 w-2/3" aria-label="Reading your sources" />}
            </div>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); send(text); }}>
              <Input aria-label="Type as the lead" placeholder="Type as the lead" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} disabled={!canRun} />
              <Button type="submit" disabled={!canRun || !text.trim() || turn.isPending}><SendIcon /> Send</Button>
            </form>
            {!canRun && <p className="text-sm text-muted-foreground">Viewers can read the bot but cannot chat with it here.</p>}
          </div>
          <div className="min-w-0 rounded-lg border bg-card p-4">
            {last ? <TurnInspector turn={last} showAutopilot={apEngine} /> : <p className="text-sm text-muted-foreground">Why this reply: the intent, sources, checks and what the bot would do next will show here.</p>}
          </div>
        </div>
      </Section>

      <SavedCases campaignId={campaignId} canRun={canRun} canEditCases={canEditCases} lines={lines} />
    </div>
  );
}

const OUTCOME_LABEL: Record<Outcome, string> = { draft: "A draft", handoff: "A handoff", stop: "A stop", no_reply: "Silence", skip: "Nothing" };

function SavedCases({ campaignId, canRun, canEditCases, lines }: { campaignId: string | null; canRun: boolean; canEditCases: boolean; lines: Line[] }) {
  const cases = useSandboxCases(campaignId);
  const actions = useSandboxActions(campaignId);
  const [name, setName] = useState("");
  const [outcome, setOutcome] = useState<Outcome>("draft");
  const [result, setResult] = useState<SuiteResult | null>(null);
  const leadSteps = lines.filter((l) => l.from === "lead").map((l) => ({ lead: l.text }));

  const run = () => actions.run.mutate({ suite: "saved", use: "published" }, { onSuccess: (r) => setResult(r.run) });
  const save = () => {
    const expect: CaseExpect = { outcome };
    actions.createCase.mutate({ name: name.trim(), steps: leadSteps, expect }, { onSuccess: () => setName("") });
  };

  return (
    <Section
      title="Your saved conversations"
      description="Optional. Save a chat with what should happen, then play them all again after you change the bot."
      aside={<Button size="sm" variant="outline" disabled={!canRun || actions.run.isPending || (cases.data?.saved.length ?? 0) === 0} onClick={run}><PlayIcon /> {actions.run.isPending ? "Playing" : "Play all"}</Button>}
    >
      {cases.isPending ? <Skeleton className="h-20 w-full" /> : cases.isError ? <p role="alert" className="text-sm text-destructive">We could not load your saved conversations. <button className="underline" onClick={() => cases.refetch()}>Try again</button></p> : cases.data.saved.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing saved yet. Chat above, then save the conversation here.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {cases.data.saved.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              <Badge variant="outline">{(Array.isArray(c.expect.outcome) ? c.expect.outcome : [c.expect.outcome]).map((o) => OUTCOME_LABEL[o]).join(" or ")}</Badge>
              {canEditCases && <Button variant="ghost" size="icon" aria-label={`Delete ${c.name}`} onClick={() => actions.deleteCase.mutate(c.id)}><Trash2Icon /></Button>}
            </li>
          ))}
        </ul>
      )}
      {result && <SuiteList result={result} />}
      {canEditCases && (
        <div className="space-y-2 rounded-lg border border-dashed p-3">
          <p className="text-sm font-medium">Save the chat above</p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1 basis-48 space-y-1.5"><Label htmlFor="case-name">Name</Label><Input id="case-name" maxLength={160} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Asks about onboarding" /></div>
            <div className="space-y-1.5">
              <Label htmlFor="case-outcome">The last message should lead to</Label>
              <Select value={outcome} onValueChange={(v) => setOutcome(v as Outcome)}>
                <SelectTrigger id="case-outcome" className="w-44"><SelectValue /></SelectTrigger>
                <SelectContent>{(Object.keys(OUTCOME_LABEL) as Outcome[]).map((o) => <SelectItem key={o} value={o}>{OUTCOME_LABEL[o]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <Button disabled={!name.trim() || leadSteps.length === 0 || actions.createCase.isPending} onClick={save}>Save</Button>
          </div>
          {leadSteps.length === 0 && <p className="text-xs text-muted-foreground">Send at least one pretend message first.</p>}
        </div>
      )}
    </Section>
  );
}

function SuiteList({ result }: { result: SuiteResult }) {
  return (
    <div className="space-y-2" aria-label="Result">
      <p className="text-sm font-medium">{result.passed ? `All ${result.total} cases passed` : `${result.failed} of ${result.total} cases failed`}</p>
      <ul className="divide-y rounded-lg border text-sm">
        {result.results.map((r) => (
          <li key={r.id} className="space-y-0.5 px-3 py-2">
            <p className="flex items-center gap-2"><Badge variant={r.passed ? "secondary" : "destructive"}>{r.passed ? "Passed" : "Failed"}</Badge>{r.name}</p>
            {r.failures.map((f) => <p key={f} className="pl-1 text-xs text-muted-foreground">{f}</p>)}
          </li>
        ))}
      </ul>
    </div>
  );
}
