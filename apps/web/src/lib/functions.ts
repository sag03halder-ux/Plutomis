/**
 * Thin client for invoking ai-server endpoints.
 *
 * The legacy Appwrite cloud-function invoker (`/functions/:name/invoke`) no
 * longer exists; the api-server exposes Groq text generation as a REST route
 * at `/api/v1/ai/generate-text` behind the `fastify.authenticate` +
 * `verifyWorkspaceAccess` preHandlers. We send cookies + the auth header so
 * both preHandlers accept the request, and the workspace header is
 * auto-injected by `getAuthHeader()` when a workspace is active.
 */

import { API_URL } from "./auth-api";
import { getAuthHeader } from "./api/api-context";

export interface GenerateGroqResponse {
  generatedText: string;
  text?: string;
  model?: string;
  warning?: string;
}

export async function generateGroqResponse(payload: {
  prompt: string;
  system?: string;
  max_tokens?: number;
  temperature?: number;
}): Promise<GenerateGroqResponse> {
  const response = await fetch(`${API_URL}/api/v1/ai/generate-text`, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...getAuthHeader(),
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(`Groq generate-text failed: ${response.status}`);
  }

  const body = await response.json();
  // Response shape: { success: true, data: { generatedText, text, model, warning } }
  const generatedText =
    body?.data?.generatedText ?? body?.data?.text ?? body?.generatedText ?? "";
  return {
    generatedText,
    text: generatedText,
    model: body?.data?.model,
    warning: body?.data?.warning,
  };
}
