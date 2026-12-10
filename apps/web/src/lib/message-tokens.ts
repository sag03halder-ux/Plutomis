/**
 * How a message with variables is read by the editor and the preview. AI written text arrives as {{ first_name }}, {firstName}, {{First Name}} and so
 * on; normaliseVariables turns every spelling it knows into the one form, then the pieces become what the editor draws: plain text, a variable pill
 * (a visible invalid pill when the name is unknown), or an AI variation tag. The preview fills in exactly what the sender fills in
 * (renderTemplate in template-variables.ts mirrors personalize-message.ts). Pure and tested.
 */
import { normaliseVariables } from "./normalise-variables";
import { PICKER_VARIABLES, isAcceptedToken, renderTemplate, type LeadSample, type SenderSample } from "./template-variables";

export type MessagePart =
  | { type: "text"; text: string }
  | { type: "var"; /** what is between the braces */ tag: string; valid: boolean }
  | { type: "ai"; id: string; prompt: string };

const PART_RE = /(\{\{AI:[^:}]+:[^}]*\}\}|\{\{[^{}\n]+\}\})/g;

export function parseMessageParts(text: string): MessagePart[] {
  const out: MessagePart[] = [];
  for (const piece of normaliseVariables(text ?? "").split(PART_RE)) {
    if (!piece) continue;
    const ai = piece.match(/^\{\{AI:([^:}]+):([^}]*)\}\}$/);
    if (ai) {
      out.push({ type: "ai", id: ai[1]!, prompt: ai[2]! });
      continue;
    }
    const v = piece.match(/^\{\{([^{}\n]+)\}\}$/);
    if (v && !/^\s*AI\s*:/i.test(v[1]!)) {
      out.push({ type: "var", tag: v[1]!, valid: isAcceptedToken(`{{${v[1]!.trim()}}}`) });
      continue;
    }
    out.push({ type: "text", text: piece });
  }
  return out;
}

/** The words on a pill: the picker's name for a short variable ("First name"), otherwise the name as written. */
export function pillLabel(tag: string): string {
  const t = tag.trim();
  return PICKER_VARIABLES.find((v) => v.token === `{{${t}}}`)?.label ?? t;
}

/** Variables in the text that the sender would not fill in (it would send them as written), once each. AI tags are not variables. */
export function unknownVariables(text: string): string[] {
  const seen = new Set<string>();
  for (const p of parseMessageParts(text)) {
    if (p.type === "var" && !p.valid) seen.add(`{{${p.tag.trim()}}}`);
  }
  return [...seen];
}

/** The message as the sender would send it to this lead (AI tags stay as they are; unknown variables stay as written). */
export function renderPreviewText(text: string, lead: LeadSample, sender: SenderSample = {}): string {
  return renderTemplate(normaliseVariables(text ?? ""), lead, sender).text;
}
