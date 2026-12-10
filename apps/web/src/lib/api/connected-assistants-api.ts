/** Connected AI assistants (Plutomis MCP OAuth): /api/v1/me/connected-assistants (api-server routes/connected-assistants). Cookie session only. */
import { apiJson } from "./http";

const BASE = "/api/v1/me/connected-assistants";

export interface ConnectedAssistant {
  clientId: string;
  /** Free text typed by whoever registered the client: show it as plain text, never as a link or markup. */
  clientName: string;
  redirectHost: string | null;
  scopes: string[];
  firstConnectedAt: string | null;
  lastTokenIssuedAt: string | null;
  refreshTokenActive: boolean;
  clientDisabled: boolean;
}

export const connectedAssistantsApi = {
  list: (signal?: AbortSignal) => apiJson<{ success: true; data: ConnectedAssistant[] }>(BASE, { signal }).then((r) => r.data),
  revoke: (clientId: string) => apiJson<{ success: true }>(`${BASE}/${encodeURIComponent(clientId)}/revoke`, { method: "POST", body: {} }),
  revokeAll: () => apiJson<{ success: true }>(`${BASE}/revoke-all`, { method: "POST", body: {} }),
};
