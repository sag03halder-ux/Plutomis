// Stub Appwrite-style entities module for sitev2.
//
// The real entities (Lead, Campaign, MessageTemplate, Account) live in
// agency-site under @/api/entities and depend on the Appwrite SDK. That SDK
// isn't wired into sitev2, so the LexicalMessageEditor (carried over from
// agency-site) needs Appwrite-shaped method stubs to resolve at build time.
//
// We wire MessageTemplate.filter to the real backend via templatesApi so
// users see THEIR templates in the editor's template picker. Other entities
// stay no-op shims — features that depend on them aren't exercised in v2 yet.

import { templatesApi, leadsApi, campaignsApi, accountsApi } from "../lib/api";

function extractWorkspaceId(args: unknown[]): string | null {
  // MessageTemplate.filter({ workspace_id: "..." }, "-$createdAt")
  for (const a of args) {
    if (a && typeof a === "object" && "workspace_id" in (a as any)) {
      const wid = (a as any).workspace_id;
      if (typeof wid === "string" && wid) return wid;
    }
  }
  if (typeof window !== "undefined") {
    try {
      return localStorage.getItem("current_workspace_id");
    } catch {
      return null;
    }
  }
  return null;
}

// The message editor asks for a few sample leads to preview merge tags ("Hi {{first_name}}"):
//   Lead.filter({ campaign_id }, "-$createdAt", 10)
// This used to ignore the limit and fetch 1,000 FULL lead records for the whole workspace, once per editor mounted on the
// page (the Campaign Flow tab mounts several): about 20 MB per page load for a workspace with thousands of leads.
// Now: the requested number of leads (default and cap below), slim list columns, and one shared request per workspace
// while it is fresh, so every editor on the page uses the same result.
const SAMPLE_DEFAULT = 10;
const SAMPLE_MAX = 25;
const SAMPLE_TTL_MS = 60_000;
const sampleCache = new Map<string, { at: number; leads: Promise<any[]> }>();

export const Lead = {
  filter: async (...args: unknown[]) => {
    const wid = extractWorkspaceId(args);
    if (!wid) return [];
    const requested = args.find((a) => typeof a === "number") as number | undefined;
    const limit = Math.min(Math.max(Math.floor(requested ?? SAMPLE_DEFAULT) || SAMPLE_DEFAULT, 1), SAMPLE_MAX);
    const key = `${wid}:${limit}`;
    const hit = sampleCache.get(key);
    if (hit && Date.now() - hit.at < SAMPLE_TTL_MS) return hit.leads;
    const leads = leadsApi
      .listPage({ workspaceId: wid, limit, orderBy: "recent" })
      .then(({ data }) => (data?.leads ?? []) as any[])
      .catch(() => [] as any[]);
    sampleCache.set(key, { at: Date.now(), leads });
    // a failed or empty result must not be remembered for a minute
    leads.then((l) => { if (l.length === 0) sampleCache.delete(key); });
    return leads;
  },
  list: async (...args: unknown[]) => Lead.filter(...args),
  get: async (..._args: unknown[]) => null,
  create: async (..._args: unknown[]) => null,
  update: async (..._args: unknown[]) => null,
  delete: async (..._args: unknown[]) => null,
};

export const Campaign = {
  filter: async (...args: unknown[]) => {
    const wid = extractWorkspaceId(args);
    if (!wid) return [];
    const { data } = await campaignsApi.list?.(wid);
    return Array.isArray(data)
      ? data
      : Array.isArray((data as any)?.campaigns)
        ? (data as any).campaigns
        : [];
  },
  list: async (...args: unknown[]) => Campaign.filter(...args),
  get: async (..._args: unknown[]) => null,
  create: async (..._args: unknown[]) => null,
  update: async (..._args: unknown[]) => null,
  delete: async (..._args: unknown[]) => null,
};

export const MessageTemplate = {
  filter: async (...args: unknown[]) => {
    const wid = extractWorkspaceId(args);
    if (!wid) return [];
    const { data } = await templatesApi.list(wid);
    return Array.isArray(data)
      ? data
      : Array.isArray((data as any)?.data)
        ? (data as any).data
        : [];
  },
  list: async (...args: unknown[]) => MessageTemplate.filter(...args),
  get: async (..._args: unknown[]) => null,
  create: async (..._args: unknown[]) => null,
  update: async (..._args: unknown[]) => null,
  delete: async (..._args: unknown[]) => null,
};

export const Account = {
  filter: async (...args: unknown[]) => {
    const wid = extractWorkspaceId(args);
    if (!wid) return [];
    const { data } = await accountsApi.listLinkedInAccounts({ workspace_id: wid });
    return Array.isArray(data)
      ? data
      : Array.isArray((data as any)?.data)
        ? (data as any).data
        : [];
  },
  list: async (...args: unknown[]) => Account.filter(...args),
  get: async (..._args: unknown[]) => null,
  create: async (..._args: unknown[]) => null,
  update: async (..._args: unknown[]) => null,
  delete: async (..._args: unknown[]) => null,
};
