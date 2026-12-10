/** The public partner application (api-server routes/referral-partner-applications, migration 207). No sign-in and no cookies. */
import { API_URL } from "../auth-api";
import { ApiError } from "./http";

export const PARTNER_CHANNELS = [
  { value: "blog", label: "Blog or website" },
  { value: "youtube", label: "YouTube or video" },
  { value: "newsletter", label: "Newsletter" },
  { value: "social", label: "Social media" },
  { value: "agency", label: "Agency or consultancy" },
  { value: "community", label: "Community or course" },
  { value: "other", label: "Something else" },
] as const;

export const PARTNER_PAYOUT_METHODS = [
  { value: "wise", label: "Wise account" },
  { value: "bank", label: "Bank transfer (sent through Wise)" },
] as const;

export interface PartnerApplicationInput {
  name: string;
  email: string;
  company?: string;
  website_url?: string;
  channel: string;
  audience_size?: string;
  country?: string;
  promotion_plan: string;
  payout_method: string;
  payout_email?: string;
  accepted_terms: boolean;
  /** Honeypot: people never see this field, so it stays empty. */
  nickname: string;
}

/** An ApiError whose `field` (when the server named one) says which input the message is about. */
export class PartnerApplicationError extends ApiError {
  field: string | null;
  constructor(message: string, status: number, code: string | null, body: unknown, field: string | null) {
    super(message, status, code, body);
    this.field = field;
  }
}

export const partnerApplicationsApi = {
  submit: async (input: PartnerApplicationInput): Promise<void> => {
    let response: Response;
    try {
      response = await fetch(`${API_URL}/api/v1/referral-partner-applications`, {
        method: "POST",
        credentials: "omit",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
    } catch {
      throw new PartnerApplicationError("We could not reach Plutomis. Check your connection and try again.", 0, null, null, null);
    }
    const body = await response.json().catch(() => null);
    if (!response.ok || !body || body.success === false) {
      const message = response.status === 429
        ? "Too many attempts from your network. Please try again in a little while."
        : typeof body?.error?.message === "string" ? body.error.message : `Something went wrong (${response.status}). Please try again.`;
      throw new PartnerApplicationError(message, response.status, typeof body?.error?.code === "string" ? body.error.code : null, body, typeof body?.error?.field === "string" ? body.error.field : null);
    }
  },
};
