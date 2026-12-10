/** "Why this reply": what the pipeline decided for one sandbox turn, in plain words. */
import { Badge } from "@/components/ui/badge";
import type { SandboxTurn } from "@/lib/api/bot-api";
import { DECISION_LABEL, effectsLine, intentLabel, profileUsedLines, stateLabel } from "@/lib/bot-queue";
import { AuditLine, SourceChips } from "@/components/bot-review/DraftCard";
import { EmailStatusChip, zoneCity } from "@/components/bot-review/SchedulingPanel";
import { approvalEffect, schedulingKindLabel } from "@/lib/bot-queue";

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="space-y-1">
    <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
    <dd className="text-sm">{children}</dd>
  </div>
);

export function TurnInspector({ turn, showAutopilot = false }: { turn: SandboxTurn; showAutopilot?: boolean }) {
  const c = turn.classification;
  return (
    <dl className="space-y-4" aria-label="Why this reply">
      <Row label="What the bot would do">
        <span className="font-medium">{DECISION_LABEL[turn.decision]}</span>
        <span className="block text-muted-foreground">{turn.summary}</span>
        {turn.reason && <Badge variant="outline" className="mt-1">{turn.reason.replace(/_/g, " ")}</Badge>}
      </Row>
      {c && (
        <Row label="How it read the message">
          {intentLabel(c.intent)} ({Math.round(c.confidence * 100)} percent, {c.source === "rules" ? "by a fixed rule" : c.source === "model" ? "by the model" : "by a quick guess"})
          {c.language && <span className="text-muted-foreground">, language {c.language}</span>}
          {c.flags.length > 0 && (
            <span className="mt-1 flex flex-wrap gap-1">
              {c.flags.map((f) => <Badge key={f} variant="outline">{f.replace(/_/g, " ")}</Badge>)}
            </span>
          )}
        </Row>
      )}
      <Row label="Conversation state">{stateLabel(turn.state_before)} to {stateLabel(turn.state_after)}</Row>
      {turn.scheduling && (
        <Row label="Scheduling">
          <span className="block font-medium">{schedulingKindLabel(turn.scheduling.step.replace(/^handoff:/, ""))}</span>
          <span className="block text-muted-foreground">Step: {turn.scheduling.phase_before.replace(/_/g, " ")} to {turn.scheduling.phase_after.replace(/_/g, " ")}{turn.scheduling.timezone ? `, times in ${zoneCity(turn.scheduling.timezone)} time` : ""}</span>
          <span className="mt-1 block"><EmailStatusChip status={turn.scheduling.email_status} address={turn.scheduling.email.address} hint={turn.scheduling.email.hint} /></span>
          {turn.scheduling.slots.length > 0 && (
            <ol className="mt-1 list-decimal space-y-0.5 pl-5 tabular-nums">{turn.scheduling.slots.map((s) => <li key={s.starts_at}>{s.label}</li>)}</ol>
          )}
          {approvalEffect(turn.scheduling.action, !!turn.scheduling.email.address) && <span className="mt-1 block text-muted-foreground">{approvalEffect(turn.scheduling.action, !!turn.scheduling.email.address)}</span>}
          {turn.scheduling.tool_calls.length > 0 && (
            <span className="mt-1 block text-xs text-muted-foreground">
              Tool calls: {turn.scheduling.tool_calls.map((t) => `${t.tool}${t.ok ? "" : " (failed)"}`).join(", ")}
              {turn.scheduling.simulated ? ". Simulated calendar." : "."}
            </span>
          )}
        </Row>
      )}
      {turn.retrieval?.ran && (
        <Row label="Knowledge it looked at">
          {turn.retrieval.unknown ? <span className="text-amber-700 dark:text-amber-300">Nothing in your knowledge matched, so it would not guess.</span> : <SourceChips sources={turn.retrieval.passages} />}
        </Row>
      )}
      {(turn.knowledge_versions?.length ?? 0) > 0 && (
        <Row label="Document versions it read">
          <ul className="space-y-0.5" data-testid="knowledge-versions">
            {turn.knowledge_versions!.map((v) => (
              <li key={`${v.source_type}:${v.source_id}`} className="flex flex-wrap items-center gap-2">
                <span className="max-w-64 truncate">{v.title || "Untitled"}</span>
                <Badge variant="outline" className="tabular-nums">version {v.version}</Badge>
                {v.source_type === "doc" && <a className="text-xs text-primary hover:underline" href={`/docs/${v.source_id}`}>Open doc</a>}
              </li>
            ))}
          </ul>
          <span className="mt-1 block text-xs text-muted-foreground">A wrong answer can be traced to the text of that version and fixed in the doc.</span>
        </Row>
      )}
      {turn.draft && (
        <>
          <Row label="Sources it cited"><SourceChips sources={turn.draft.sources} /></Row>
          <Row label="Checks"><AuditLine audit={turn.draft.audit} /></Row>
        </>
      )}
      {turn.assist && (
        <Row label="If Assist were on">
          <span className="font-medium" data-testid="assist-verdict">{turn.assist.would_auto_send ? "Assist would send this by itself." : "Assist would leave this draft for you."}</span>
          <span className="block text-muted-foreground">
            {turn.assist.would_auto_send
              ? `Low risk${turn.assist.soft_flags.length > 0 ? ", and it would be copied to the sampled list because it quotes a price" : ""}. Daily limits, working hours and the model budget are checked live.`
              : "A person approves it because:"}
          </span>
          {!turn.assist.would_auto_send && (
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
              {turn.assist.reasons.map((r) => <li key={r.code}>{r.message}</li>)}
            </ul>
          )}
        </Row>
      )}
      {showAutopilot && turn.autopilot && (
        <Row label="If Autopilot were on">
          <span className="font-medium" data-testid="autopilot-verdict">{turn.autopilot.action === "send" ? "Autopilot would send this by itself." : "Autopilot would hand this conversation to a person."}</span>
          <span className="block text-muted-foreground">
            {turn.autopilot.message} The limits, working hours and the account are checked live.
          </span>
          {turn.autopilot.action === "handoff" && turn.autopilot.reasons.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
              {turn.autopilot.reasons.slice(0, 4).map((r) => <li key={r.code}>{r.message}</li>)}
            </ul>
          )}
        </Row>
      )}
      {turn.handoff && (
        <Row label="Handoff">
          <span className="block">{turn.handoff.summary}</span>
          {turn.handoff.suggestedReply && <span className="mt-1 block rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">{turn.handoff.suggestedReply}</span>}
        </Row>
      )}
      {turn.profile_fields_dropped.length > 0 && <Row label="Profile text dropped">The fields {turn.profile_fields_dropped.join(", ")} looked like instructions and were not shown to the model.</Row>}
      {profileUsedLines(turn).length > 0 && (
        <Row label="From your Business profile">
          <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground" data-testid="profile-used">
            {profileUsedLines(turn).map((l) => <li key={l}>{l}</li>)}
          </ul>
        </Row>
      )}
      <Row label="Settings in effect">
        <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
          {effectsLine(turn).map((l) => <li key={l}>{l}</li>)}
        </ul>
      </Row>
      <p className="text-xs text-muted-foreground">
        {turn.based_on === "published" ? `Saved version ${turn.published_version ?? "none"}` : "Your settings on screen"}, {turn.tokens.in + turn.tokens.out} tokens, {turn.latency_ms} ms.
      </p>
    </dl>
  );
}
