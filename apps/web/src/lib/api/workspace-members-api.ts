/**
 * Workspace members for pickers and @mentions.
 * POST /api/v1/workspace/members/list { workspace_id } -> { members: [...] }.
 * The endpoint ships separately; a 404 (not deployed yet) is treated as "no members".
 */

import { ApiError, apiJson } from "./http";

export type WorkspaceRole = "owner" | "admin" | "member" | "viewer";

export interface WorkspaceMember {
  user_id: string;
  name: string;
  avatar_url: string | null;
  role: WorkspaceRole | string;
}

interface MembersResponse {
  members?: WorkspaceMember[];
  data?: { members?: WorkspaceMember[] };
}

export async function listWorkspaceMembers(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<WorkspaceMember[]> {
  try {
    const res = await apiJson<MembersResponse>("/api/v1/workspace/members/list", {
      method: "POST",
      body: { workspace_id: workspaceId },
      signal,
    });
    const members = res.members ?? res.data?.members;
    return Array.isArray(members) ? members : [];
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return [];
    throw err;
  }
}
