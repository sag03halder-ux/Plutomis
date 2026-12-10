/**
 * The pure part of the Campaign Flow tab: which steps exist, how they are built from a campaign and its saved
 * flow_settings, what gets persisted, and the plain-words summaries the cards show. Nothing here touches React state or
 * the API; CampaignFlowTab keeps the effects and handlers and calls these.
 */
import type React from "react";
import { Award, Heart, Mail, MessageSquare, UserMinus, UserPlus } from "lucide-react";

// Shape that mirrors the agency-site flow-step config. Anything the UI mutates for a step lives under `settings`;
// the per-flag DB columns are derived from these when saving.
export interface FlowStepSettings {
  days?: number;
  hours?: number;
  inmail_subject?: string;
  messages?: unknown[];
}

export type FlowStepId = "send_inmail" | "connection" | "accept_incoming" | "follow_up" | "react_post" | "endorse_skill" | "withdraw_request";

export interface FlowStep {
  id: FlowStepId;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  isActive: boolean;
  isRequired: boolean;
  premiumRequired?: boolean;
  hasConfigButton?: boolean;
  settings?: FlowStepSettings;
}

export interface PremiumAccountLike {
  is_premium?: boolean;
  linkedin_account_type?: string | null;
}

/**
 * Defensive premium gate: in case linkedin_accounts.is_premium is stale or wrong, also recognise Sales Navigator and
 * Recruiter accounts as premium-like. (A backend bug once wrote is_premium=0 for these although linkedin_account_type
 * was set to sales_navigator or recruiter; see backfill-is-premium.cjs.)
 */
export function isPremiumLike(account: PremiumAccountLike | null | undefined): boolean {
  return !!account?.is_premium || account?.linkedin_account_type === "sales_navigator" || account?.linkedin_account_type === "recruiter";
}

/** The step list before it is merged with what was saved and filtered by lead-sheet type. */
export function buildDefaultSteps(campaign: Record<string, any>): FlowStep[] {
  return [
    {
      id: "send_inmail",
      title: "Send InMail",
      description: "Message people you are not connected to yet, without a connection request.",
      icon: Mail,
      isActive: !!campaign.enable_inmail,
      isRequired: false,
      premiumRequired: true,
      settings: { inmail_subject: campaign.inmail_subject || "" },
    },
    {
      id: "connection",
      title: "Connection Request",
      description: "Ask your targets to connect, with an optional personal note.",
      icon: UserPlus,
      isActive: campaign.enable_connection_request !== false,
      isRequired: false,
      hasConfigButton: true,
      premiumRequired: true,
    },
    {
      id: "accept_incoming",
      title: "Accept Incoming Requests",
      description: "Automatically accept pending connection requests from leads",
      icon: UserPlus,
      isActive: !!campaign.accept_incoming_requests,
      isRequired: false,
    },
    {
      id: "follow_up",
      title: "Follow-up Messages",
      description: "Send personalized messages to leads after they accept your connection request",
      icon: MessageSquare,
      isActive: true,
      isRequired: false,
      hasConfigButton: true,
    },
    {
      id: "react_post",
      title: "React to a post",
      description: "Engage your targets by reacting to their latest post",
      icon: Heart,
      isActive: !!campaign.enable_react_to_post,
      isRequired: false,
      settings: {
        days: campaign.react_delay_days !== undefined ? Number(campaign.react_delay_days) : 0,
        hours: campaign.react_delay_hours !== undefined ? Number(campaign.react_delay_hours) : 1,
      },
    },
    {
      id: "endorse_skill",
      title: "Endorse a skill",
      description: "Endorse the first skill of accepted connections to build rapport",
      icon: Award,
      isActive: !!campaign.enable_endorse_skill,
      isRequired: false,
      settings: {
        days: campaign.endorse_delay_days !== undefined ? Number(campaign.endorse_delay_days) : 1,
        hours: campaign.endorse_delay_hours !== undefined ? Number(campaign.endorse_delay_hours) : 0,
      },
    },
    {
      id: "withdraw_request",
      title: "Withdraw Connection Request",
      description: "Automatically withdraw pending connection requests after specified days",
      icon: UserMinus,
      isActive: campaign.enable_withdraw_request !== undefined ? !!campaign.enable_withdraw_request : true,
      isRequired: false,
      settings: { days: campaign.withdraw_delay_days !== undefined ? Number(campaign.withdraw_delay_days) : 7 },
    },
  ];
}

/** Merge the persisted flow_settings JSON (if present) so per-step toggles and settings survive reloads. */
export function mergeSavedSteps(steps: FlowStep[], rawFlowSettings: unknown): FlowStep[] {
  const savedStepsMap: Record<string, Partial<FlowStep>> = {};
  try {
    const parsed = typeof rawFlowSettings === "string" ? JSON.parse(rawFlowSettings || "[]") : rawFlowSettings;
    if (Array.isArray(parsed)) {
      for (const s of parsed) {
        if (s && s.id) savedStepsMap[s.id] = s;
      }
    }
  } catch {
    // ignore parse errors
  }
  return steps.map((step) => {
    const saved = savedStepsMap[step.id];
    if (!saved) return step;
    return {
      ...step,
      isActive: saved.isActive !== undefined ? !!saved.isActive : step.isActive,
      settings: { ...(step.settings || {}), ...(saved.settings || {}) },
    };
  });
}

/** What one save of the flow writes: the flow_settings JSON plus the per-flag columns derived from it. */
export function buildFlowPayload(steps: FlowStep[]) {
  const simplified = steps.map((s) => ({ id: s.id, isActive: s.isActive, settings: s.settings || {} }));
  const reactStep = steps.find((s) => s.id === "react_post");
  const endorseStep = steps.find((s) => s.id === "endorse_skill");
  const withdrawStep = steps.find((s) => s.id === "withdraw_request");
  const inmailStep = steps.find((s) => s.id === "send_inmail");
  return {
    flowSettings: JSON.stringify(simplified),
    enableReactToPost: !!reactStep?.isActive,
    reactDelayDays: Number(reactStep?.settings?.days || 0),
    reactDelayHours: Number(reactStep?.settings?.hours || 1),
    enableEndorseSkill: !!endorseStep?.isActive,
    endorseDelayDays: Number(endorseStep?.settings?.days || 1),
    endorseDelayHours: Number(endorseStep?.settings?.hours || 0),
    enableWithdrawRequest: withdrawStep ? !!withdrawStep.isActive : true,
    withdrawDelayDays: Number(withdrawStep?.settings?.days || 7),
    acceptIncomingRequests: !!steps.find((s) => s.id === "accept_incoming")?.isActive,
    enableConnectionRequest: steps.find((s) => s.id === "connection")?.isActive ?? true,
    enableInmail: !!inmailStep?.isActive,
    inmailSubject: inmailStep?.settings?.inmail_subject || "",
  } as const;
}

/** The same values under the API's snake_case keys, which is how the local campaign state holds them. */
export function payloadToCampaignPatch(p: ReturnType<typeof buildFlowPayload>) {
  return {
    flow_settings: p.flowSettings,
    enable_react_to_post: p.enableReactToPost,
    react_delay_days: p.reactDelayDays,
    react_delay_hours: p.reactDelayHours,
    enable_endorse_skill: p.enableEndorseSkill,
    endorse_delay_days: p.endorseDelayDays,
    endorse_delay_hours: p.endorseDelayHours,
    enable_withdraw_request: p.enableWithdrawRequest,
    withdraw_delay_days: p.withdrawDelayDays,
    accept_incoming_requests: p.acceptIncomingRequests,
    enable_connection_request: p.enableConnectionRequest,
    enable_inmail: p.enableInmail,
    inmail_subject: p.inmailSubject,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Words for the cards. Everything is computed from the saved settings; nothing is estimated.
// ---------------------------------------------------------------------------------------------------------------

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "1 day and 2 hours", "3 hours", "0 days". */
export function describeDelay(days: number, hours: number): string {
  const d = Math.max(0, Math.round(days || 0));
  const h = Math.max(0, Math.round(hours || 0));
  if (d && h) return `${plural(d, "day")} and ${plural(h, "hour")}`;
  if (h) return plural(h, "hour");
  return plural(d, "day");
}

/** One line about how a step is set up, or null when there is nothing to add. */
export function stepSummary(step: FlowStep, campaign: Record<string, any>): string | null {
  const days = Number(step.settings?.days ?? 0);
  switch (step.id) {
    case "react_post":
      return `Reacts ${describeDelay(step.settings?.days || 0, step.settings?.hours || 1)} after reaching out`;
    case "endorse_skill":
      return `Endorses ${describeDelay(step.settings?.days || 0, step.settings?.hours || 0)} after the connection is accepted`;
    case "withdraw_request":
      return `Withdraws a request that is still pending after ${plural(days || 7, "day")}`;
    case "accept_incoming":
      return "Accepts a request when a lead sends one. When this is off, requests are ignored.";
    case "connection": {
      const note = typeof campaign.message_template === "string" ? campaign.message_template.trim() : "";
      return note ? null : "No personal note. The default connection request is sent.";
    }
    default:
      return null;
  }
}

/** Messages that actually have text. Follow-ups with only an empty draft count as none. */
export function writtenMessages<T extends { message?: string }>(list: T[] | null | undefined): T[] {
  return (list ?? []).filter((m) => typeof m?.message === "string" && m.message.trim() !== "");
}

/** Parse a list that the API may hand over as a JSON string. */
export function parseList<T = any>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === "string") {
    try {
      const v = JSON.parse(raw || "[]");
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Shorten a message to one line for a card preview, keeping variables readable. */
export function oneLine(text: string, max = 110): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** "3 of 6 steps on": follow-ups are always part of the flow, so they count as on. */
export function countStepsOn(steps: FlowStep[]): { on: number; total: number } {
  return { on: steps.filter((s) => s.isActive).length, total: steps.length };
}

export type StepStatus = "on" | "off" | "always" | "locked";

export function stepStatus(step: FlowStep, locked: boolean): StepStatus {
  if (step.id === "follow_up" || step.isRequired) return "always";
  if (locked && !step.isActive) return "locked";
  return step.isActive ? "on" : "off";
}
