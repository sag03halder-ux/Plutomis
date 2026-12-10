/** Limits and the current pitch deck for the "Attach files" control. Server contract: appwrite-functions/api-server/src/routes/message-attachments. */
import { apiJson } from "./http";
import type { AttachmentChannel, AttachmentLimits, AttachmentRef } from "../message-attachments";

export interface AttachmentConfig {
  limits: AttachmentLimits;
  pitch_deck: { available: false } | { available: true; name: string; mime: string; size_bytes: number };
}

export const messageAttachmentsApi = {
  config: (signal?: AbortSignal) => apiJson<{ success: true; data: AttachmentConfig }>("/api/v1/message-attachments/config", { signal }).then((r) => r.data),
  /** The list as the server would store it (name, type and size read from Files), or an ApiError naming what is wrong. */
  check: (channel: AttachmentChannel, attachments: AttachmentRef[]) =>
    apiJson<{ success: true; data: { attachments: AttachmentRef[] } }>("/api/v1/message-attachments/check", { method: "POST", body: { channel, attachments } }).then((r) => r.data.attachments),
};
