/**
 * Raise pitch deck client: /api/v1/funding/raise/deck (api-server routes/funding-raise-deck) and the public link /api/v1/public/raise-deck/:token.
 * The workspace goes in the x-workspace-id header (api-context.ts). Nothing here sends a message: the server only stores the deck and makes links.
 */
import { API_URL } from "../auth-api";
import { ApiError, apiJson } from "./http";
import { getAuthHeader } from "./api-context";

export type DeckKind = "pdf" | "pptx";
export interface Deck { name: string; kind: DeckKind; mime: string; size_bytes: number; uploaded_at: string; uploaded_by: string | null }
export type DeckLinkStatus = "active" | "expired" | "revoked";
export interface DeckLink {
  id: string;
  token: string;
  /** the page a visitor opens, for example /deck/<token>; the web origin is added by the caller */
  path: string;
  label: string | null;
  target_id: string | null;
  status: DeckLinkStatus;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  view_count: number;
  last_viewed_at: string | null;
}
export interface DeckLimits { max_upload_mb: number; kinds: DeckKind[] }
export interface DeckAnswer { deck: Deck | null; links: DeckLink[]; limits: DeckLimits }
export interface PublicDeck { name: string; kind: DeckKind; size_bytes: number; previewable: boolean }

type Env<T> = { success: true; data: T };
const B = "/api/v1/funding/raise";
const P = "/api/v1/public/raise-deck";

export const getDeck = async (signal?: AbortSignal): Promise<DeckAnswer> => (await apiJson<Env<DeckAnswer>>(`${B}/deck`, { signal })).data;

/** Upload (or replace) the deck with progress: fetch cannot report upload progress, XMLHttpRequest can. Rejects with an ApiError that carries the server's message. */
export function uploadDeck(file: File, opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {}): Promise<DeckAnswer> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}${B}/deck`);
    xhr.withCredentials = true;
    for (const [k, v] of Object.entries(getAuthHeader())) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) opts.onProgress?.(e.loaded / e.total); };
    xhr.onerror = () => reject(new ApiError("Network error. Check your connection and try again.", 0));
    xhr.onabort = () => reject(new ApiError("Upload cancelled", 0));
    xhr.onload = () => {
      let body: any = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && body?.data?.deck) {
        opts.onProgress?.(1);
        resolve(body.data as DeckAnswer);
        return;
      }
      const raw = body?.error;
      reject(new ApiError((typeof raw === "string" ? raw : raw?.message) || `Upload failed (${xhr.status})`, xhr.status, typeof raw?.code === "string" ? raw.code : null));
    };
    opts.signal?.addEventListener("abort", () => xhr.abort());
    const form = new FormData();
    form.append("file", file, file.name);
    xhr.send(form);
  });
}

export const deleteDeck = async (): Promise<{ deleted: boolean; links_revoked: number }> => (await apiJson<Env<{ deleted: boolean; links_revoked: number }>>(`${B}/deck`, { method: "DELETE" })).data;

/** The founder's own copy of the deck as a blob (the route is private: it needs the login and the workspace header, so a plain link cannot open it). */
export async function fetchDeckBlob(disposition: "inline" | "attachment"): Promise<Blob> {
  const res = await fetch(`${API_URL}${B}/deck/file?disposition=${disposition}`, { credentials: "include", headers: { ...getAuthHeader() } });
  if (!res.ok) {
    const body: any = await res.json().catch(() => null);
    throw new ApiError(body?.error?.message || `Could not open the deck (${res.status})`, res.status);
  }
  return res.blob();
}

export const createDeckLink = async (input: { label?: string | null; expires_in_days?: number | null }): Promise<DeckLink> =>
  (await apiJson<Env<{ link: DeckLink }>>(`${B}/deck/links`, { method: "POST", body: input })).data.link;
export const revokeDeckLink = async (id: string): Promise<DeckLink> =>
  (await apiJson<Env<{ link: DeckLink }>>(`${B}/deck/links/${encodeURIComponent(id)}/revoke`, { method: "POST" })).data.link;
/** The link for one pipeline investor: the active one made for them before, else a new one. Only makes the link; the message is a draft a person sends. */
export const getTargetDeckLink = async (targetId: string): Promise<{ link: DeckLink; created: boolean }> =>
  (await apiJson<Env<{ link: DeckLink; created: boolean }>>(`${B}/targets/${encodeURIComponent(targetId)}/deck-link`, { method: "POST" })).data;

// ---- the public side: no cookies, no workspace header; the token in the address is the credential -----------------------------------------

export class PublicDeckError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.name = "PublicDeckError"; this.status = status; }
  get notFound() { return this.status === 404; }
}
export async function getPublicDeck(token: string, signal?: AbortSignal): Promise<PublicDeck> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${P}/${encodeURIComponent(token)}`, { credentials: "omit", signal });
  } catch {
    throw new PublicDeckError("Network error", 0);
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok || !body?.data) throw new PublicDeckError(body?.error?.message || `Request failed (${res.status})`, res.status);
  return body.data as PublicDeck;
}
/** The address of the file itself (opened by the visitor's own click, so the server counts one view). */
export const publicDeckFileUrl = (token: string, download = false) => `${API_URL}${P}/${encodeURIComponent(token)}/file${download ? "?download=1" : ""}`;
