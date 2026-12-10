/**
 * The shared Business Profile (migration 67): company, ICP segments, voices, keywords, red lines and how we sell. Routes: api-server
 * routes/business-profile. The workspace comes from the `x-workspace-id` header that apiJson adds. A stale `revision` is a 409 (code `conflict`).
 */

import { apiJson } from "./http";

export type VoiceTone = "professional" | "casual" | "authoritative" | "friendly" | "humorous" | "bold";
export type PostStyle = "conversational" | "storytelling" | "data_driven" | "educational" | "provocative";

export interface RedLines {
  forbidden_words: string[];
  forbidden_claims: string[];
  forbidden_topics: string[];
}
export interface ProfileCore {
  what_we_do: string;
  what_we_sell: string;
  offer_summary: string;
  proof_points: string[];
  competitors: string[];
  how_we_sell: string;
  red_lines: RedLines;
  meetings_good_fit_only: boolean;
}
export interface Segment {
  id: string;
  name: string;
  is_primary: boolean;
  summary: string;
  titles: string[];
  industries: string[];
  company_sizes: string[];
  regions: string[];
  pains: string[];
  exclusions: string[];
  angle: string;
  position: number;
}
export interface Voice {
  user_id: string | null;
  voice_prompt: string;
  tone: string;
  post_style: string;
  audience: string;
  forbidden_words: string[];
  example_post_ids: string[];
}
export interface ConsumerInfo {
  id: "content_automation" | "reply_bot" | "booking_bot" | "lead_finding" | "copilot";
  name: string;
  status: "live" | "planned";
  reads: { field: string; label: string }[];
  description: string;
  href: string;
  note?: string;
}
export interface ProfilePermissions {
  role: string;
  can_edit_profile: boolean;
  can_edit_own_voice: boolean;
  can_edit_workspace_voice: boolean;
}
export interface ProfileView {
  exists: boolean;
  empty: boolean;
  revision: number;
  updated_at: string | null;
  updated_by: string | null;
  profile: ProfileCore;
  segments: Segment[];
  keywords: string[];
  voice: { mine: Voice | null; workspace_default: Voice | null; mine_inherits: boolean };
  permissions: ProfilePermissions;
  limits: Record<string, number>;
  consumers: ConsumerInfo[];
  content_setup_available: boolean;
}
export interface DiffLine {
  path: string;
  label: string;
  from: string;
  to: string;
}
export interface WriteResult {
  changed: boolean;
  revision: number;
  diff: DiffLine[];
  version: number | null;
  view: ProfileView;
  id?: string;
}
export interface VersionSummary {
  version: number;
  note: string | null;
  created_by: string | null;
  created_at: string | null;
}

export type SectionName = "company" | "how_we_sell" | "red_lines" | "keywords";
export type SegmentInput = Partial<Omit<Segment, "id" | "position">>;
export type VoiceInput = Partial<Pick<Voice, "voice_prompt" | "tone" | "post_style" | "audience" | "forbidden_words">>;

export const getBusinessProfile = (signal?: AbortSignal) => apiJson<{ success: true; data: ProfileView }>("/api/v1/business-profile", { signal }).then((r) => r.data);

const write = (path: string, method: "PUT" | "POST" | "DELETE", body?: unknown) => apiJson<{ success: true; data: WriteResult }>(`/api/v1/business-profile${path}`, { method, body }).then((r) => r.data);

export const saveSection = (section: SectionName, data: Record<string, unknown>, revision?: number, note?: string) => write(`/sections/${section}`, "PUT", { data, revision, note });
export const createSegment = (input: SegmentInput & { name: string }, revision?: number) => write("/segments", "POST", { ...input, revision });
export const updateSegment = (id: string, input: SegmentInput, revision?: number) => write(`/segments/${encodeURIComponent(id)}`, "PUT", { ...input, revision });
export const deleteSegment = (id: string, revision?: number) => write(`/segments/${encodeURIComponent(id)}${revision !== undefined ? `?revision=${revision}` : ""}`, "DELETE");
export const reorderSegments = (ids: string[], revision?: number) => write("/segments/reorder", "POST", { ids, revision });
export const saveVoice = (scope: "mine" | "workspace", input: VoiceInput, revision?: number) => write("/voice", "PUT", { scope, ...input, revision });
export const deleteMyVoice = () => write("/voice", "DELETE");
export const startFromContentSetup = () => write("/start-from-content-setup", "POST", {});
export const restoreProfileVersion = (version: number, revision?: number) => write(`/versions/${version}/restore`, "POST", { revision });

export const listProfileVersions = (signal?: AbortSignal) => apiJson<{ success: true; data: { versions: VersionSummary[] } }>("/api/v1/business-profile/versions", { signal }).then((r) => r.data.versions);
