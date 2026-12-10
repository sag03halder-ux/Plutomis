/**
 * The warm-intro messages a founder can add to the Message Library from an investor's record. Same pattern as the starter messages
 * (components/library/library-model.ts): constants here, created as ordinary workspace templates ONLY when a person clicks, never automatically,
 * and nothing is sent by creating them. They use only the variables the sender replaces, so there is no blank to fill in before sending.
 * No dashes in the text.
 */
import { templatesApi } from "@/lib/api/templates-api";

export interface WarmIntroTemplate { name: string; type: string; message: string }

export const WARM_INTRO_TEMPLATES: WarmIntroTemplate[] = [
  {
    name: "Warm intro request",
    type: "follow_up",
    message:
      "Hi {{first_name}}, {{Sender First Name}} here from {{Sender Current Company}}. Congratulations on what you have built at {{company}}. I am raising a round and I would value a warm introduction to an investor who backs teams like ours. Would you be open to making one introduction if I send you a short note you can forward? If it is not a fit, no worries at all.",
  },
  {
    name: "Forwardable blurb",
    type: "follow_up",
    message:
      "Thanks, {{first_name}}, that is kind of you. Below is a short note you can forward as it is. I am {{Sender First Name}}, {{Sender Occupation}} at {{Sender Current Company}}. We are raising a round and I would value a 20 minute call. I am happy to send a one page summary first if that is easier.",
  },
];

export type AddWarmIntroResult = { added: string[]; existing: string[] };

/** Creates the templates that are not in the library yet (matched by name). Throws with the server's message when one cannot be created. */
export async function addWarmIntroTemplates(workspaceId: string): Promise<AddWarmIntroResult> {
  const list = await templatesApi.list(workspaceId);
  if (list.error) throw new Error(list.error.message);
  const have = new Set((list.data ?? []).map((t) => (t.name ?? "").trim().toLowerCase()));
  const added: string[] = [];
  const existing: string[] = [];
  for (const t of WARM_INTRO_TEMPLATES) {
    if (have.has(t.name.toLowerCase())) {
      existing.push(t.name);
      continue;
    }
    const { error } = await templatesApi.create({ name: t.name, type: t.type, message: t.message, workspace_id: workspaceId });
    if (error) throw new Error(error.message);
    added.push(t.name);
  }
  return { added, existing };
}
