/**
 * SOP (Standard Operating Procedure) document API client.
 *
 * Wraps the api-server endpoints used to upload, index, and delete the
 * RAG knowledge PDFs attached to a campaign's AI Conversation Manager:
 *   - POST /api/v1/storage/:bucketId/upload   (R2 multipart upload)
 *   - POST /api/v1/sop/index                  (extract + embed PDF chunks)
 *   - POST /api/v1/sop/delete                 (purge vectors + optional R2 file)
 *
 * Returns the same { data, error } envelope as the other api/* clients.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

const SOP_BUCKET_ID =
  (import.meta.env.VITE_SOP_BUCKET_ID as string | undefined) || "sop";

export interface SOPUploadResult {
  $id: string;
  url: string;
  bucketId: string;
}

export interface SOPIndexResult {
  success: boolean;
  chunks_indexed?: number;
  chunks?: number;
  chunk_count?: number;
  total_chunks?: number;
  document_id?: string;
  document_name?: string;
  test_mode?: boolean;
  message?: string;
  error?: string;
}

export interface SOPDocumentInfo {
  id: string;
  name: string;
  size_bytes: number;
  chunk_count: number;
}

export interface SOPDeleteResult {
  success: boolean;
  deleted_vectors?: number;
  deleted_storage?: boolean;
  error?: string;
}

async function jsonRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<{ data: T | null; error: { message: string } | null }> {
  try {
    const { headers: customHeaders, ...rest } = options;
    const response = await fetch(`${API_URL}${path}`, {
      ...rest,
      credentials: "include",
      headers: {
        ...(rest.body && !(rest.body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
        ...(customHeaders || {}),
        ...getAuthHeader(),
      },
    });

    const body: ApiResponse<T> = await response.json();
    if (!response.ok || !body.success) {
      return {
        data: null,
        error: { message: body.error?.message || "Request failed" },
      };
    }
    return { data: body.data ?? null, error: null };
  } catch (err: any) {
    return {
      data: null,
      error: { message: err?.message || "Network error" },
    };
  }
}

export const sopApi = {
  /**
   * Upload a PDF file to the R2 SOP bucket.
   * The browser sends the raw file as the request body so the server can
   * stream it via multipart parsing. The returned `$id` is what we persist
   * on the campaign row as `ai_conversation_sop_document_id`.
   */
  uploadPDF: async (
    file: File,
    bucketId: string = SOP_BUCKET_ID,
  ): Promise<{
    data: SOPUploadResult | null;
    error: { message: string } | null;
  }> => {
    try {
      const response = await fetch(
        `${API_URL}/api/v1/storage/${encodeURIComponent(bucketId)}/upload`,
        {
          method: "POST",
          credentials: "include",
          // Don't set Content-Type — browser sets it with the FormData boundary
          headers: { ...getAuthHeader() },
          body: file,
        },
      );
      const body: ApiResponse<SOPUploadResult> = await response.json();
      if (!response.ok || !body.success) {
        return {
          data: null,
          error: {
            message: body.error?.message || `Upload failed (${response.status})`,
          },
        };
      }
      return { data: body.data ?? null, error: null };
    } catch (err: any) {
      return {
        data: null,
        error: { message: err?.message || "Network error" },
      };
    }
  },

  /**
   * Trigger RAG indexing for a previously-uploaded SOP PDF.
   * Backend downloads from R2, splits into chunks, embeds, and stores vectors.
   */
  index: (params: {
    fileId: string;
    fileName?: string;
    bucketId?: string;
    userId?: string;
    campaignId?: string;
    workspaceId?: string;
    async?: boolean;
  }) =>
    jsonRequest<SOPIndexResult>("/api/v1/sop/index", {
      method: "POST",
      body: JSON.stringify({
        file_id: params.fileId,
        file_name: params.fileName,
        bucket_id: params.bucketId ?? SOP_BUCKET_ID,
        user_id: params.userId,
        campaign_id: params.campaignId,
        workspace_id: params.workspaceId,
        async: params.async ?? false,
      }),
    }),

  /**
   * Name, size and chunk count of an indexed document. Read from the database: the PDF itself is
   * removed from storage once it is indexed, so its download link cannot be used for this any more.
   * A 404 means the document no longer exists for this workspace.
   */
  info: async (
    fileId: string,
    bucketId: string = SOP_BUCKET_ID,
  ): Promise<{ data: SOPDocumentInfo | null; notFound: boolean; error: { message: string } | null }> => {
    try {
      const response = await fetch(
        `${API_URL}/api/v1/sop/${encodeURIComponent(fileId)}/info?bucket_id=${encodeURIComponent(bucketId)}`,
        { credentials: "include", headers: { ...getAuthHeader() } },
      );
      if (response.status === 404) return { data: null, notFound: true, error: null };
      const body: ApiResponse<SOPDocumentInfo> = await response.json();
      if (!response.ok || !body.success) {
        return { data: null, notFound: false, error: { message: body.error?.message || "Request failed" } };
      }
      return { data: body.data ?? null, notFound: false, error: null };
    } catch (err: any) {
      return { data: null, notFound: false, error: { message: err?.message || "Network error" } };
    }
  },

  /**
   * Purge the SOP's vectors (and optionally the underlying R2 object).
   * `deleteStorage: true` also releases the document's record and removes the PDF if it is still stored
   * (a missing PDF is fine: new documents no longer keep it after indexing).
   */
  delete: (params: {
    fileId: string;
    bucketId?: string;
    deleteStorage?: boolean;
  }) =>
    jsonRequest<SOPDeleteResult>("/api/v1/sop/delete", {
      method: "POST",
      body: JSON.stringify({
        file_id: params.fileId,
        bucket_id: params.bucketId ?? SOP_BUCKET_ID,
        delete_storage: params.deleteStorage ?? false,
      }),
    }),
};

export { SOP_BUCKET_ID };