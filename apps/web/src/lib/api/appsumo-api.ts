/** AppSumo lifetime codes (api-server routes/appsumo). The plain code is only ever sent, never shown back: the server returns the last 4 characters. */
import { apiJson } from "./http";

export type AppsumoRefusal =
  | "invalid_code"
  | "code_revoked"
  | "code_already_used"
  | "stack_limit_reached"
  | "not_billing_eligible"
  | "too_many_attempts"
  | "profile_not_found";

export interface AppsumoStatus {
  codes_redeemed: number;
  max_codes: number;
  lifetime_seats: number;
  credits_per_code: number;
  can_redeem: boolean;
  reason_if_not: "not_billing_eligible" | "stack_limit_reached" | null;
  codes: { code_hint: string; redeemed_at: string | null }[];
}

export interface AppsumoRedeemResult extends AppsumoStatus {
  already_redeemed: boolean;
  redeemed_hint: string;
}

export const appsumoApi = {
  /** 404 (ApiError status 404) while redemption is switched off on the server. */
  status: () => apiJson<{ success: true; data: AppsumoStatus }>("/api/v1/appsumo/status").then((r) => r.data),
  redeem: (code: string) => apiJson<{ success: true; data: AppsumoRedeemResult }>("/api/v1/appsumo/redeem", { method: "POST", body: { code } }).then((r) => r.data),
};
