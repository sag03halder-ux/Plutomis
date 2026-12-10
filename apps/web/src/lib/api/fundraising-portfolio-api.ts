/**
 * Portfolio client: GET /api/v1/fundraising/funds/:slug/portfolio and GET /api/v1/fundraising/portfolio/summary
 * (api-server routes/fundraising-portfolio). The data is global (the same for every workspace) and read only here; the server
 * computes every number and the activity verdict, this module only types the answer.
 */
import { apiJson } from "./http";

export interface PortfolioFounder {
  name: string;
  linkedin_url: string | null;
}

export interface PortfolioDeal {
  id: string;
  company: string;
  company_url: string | null;
  /** A sector key such as "fintech" (see SECTOR_LABELS in lib/fundraising-portfolio). */
  sector: string | null;
  /** A stage key such as "series_a". */
  stage: string | null;
  /** The year the source states, or null when it states none. */
  year: number | null;
  founders: PortfolioFounder[];
  source_url: string | null;
  /** True once a person has checked the row against its source; false is shown as "Unverified". */
  verified: boolean;
  /** "unconfirmed": the company name was not found in the fund's own page text (hidden by default, never used for matching or outreach). */
  evidence?: "page" | "unconfirmed";
}

/** year null is the trailing "Year not stated" group. */
export interface PortfolioYear {
  year: number | null;
  deals: PortfolioDeal[];
}

export interface FocusTally {
  key: string;
  count: number;
  /** Part of the deals that carry this label, 0 to 1. */
  share: number;
}

export interface Focus {
  deals: number;
  sectors: FocusTally[];
  stages: FocusTally[];
  unlabelled_sector: number;
  unlabelled_stage: number;
  from_year: number | null;
}

export type ActivityVerdict = "active" | "quiet" | "unknown";

export interface PortfolioActivity {
  verdict: ActivityVerdict;
  last_deal_year: number | null;
  /** A plain sentence built from the data. */
  reason: string;
}

export interface OutreachFounder {
  name: string;
  linkedin_url: string | null;
  company: string;
  /** null when the deal's source states no year. */
  year: number | null;
  fund_slug: string;
  /** "unconfirmed" when every deal that names this person is unconfirmed. */
  evidence?: "page" | "unconfirmed";
}

export interface FundPortfolio {
  fund: { slug: string; name: string };
  deals_total: number;
  /** One entry per person across every deal (the lists below carry the first 50 only). */
  founders_total?: number;
  /** Deals and founders left out because their name was not found on the fund's page (an older server sends nothing). */
  unconfirmed_deals?: number;
  unconfirmed_founders?: number;
  /** The unconfirmed deals by year (null = no stated year), to total a year when they are shown. */
  unconfirmed_by_year?: Array<{ year: number | null; count: number }>;
  unverified_deals: number;
  /** Deals whose source states no year: they never count for last_deal_year or the activity verdict. */
  undated_deals: number;
  last_deal_year: number | null;
  /** Newest year first; a last entry with year null counts the deals with no stated year. */
  deals_by_year: Array<{ year: number | null; count: number }>;
  /** Newest year first, then the group with year null. */
  years: PortfolioYear[];
  actual_focus: { all: Focus; last_3_years: Focus };
  activity: PortfolioActivity;
  founders: OutreachFounder[];
}

export interface PortfolioSummaryItem {
  fund_id: string;
  last_deal_year: number | null;
  deals: number;
  activity: ActivityVerdict;
}

/** A page of a list that loads 50 at a time. next_offset is where the next page starts, null at the end. `unconfirmed_total` is how many rows are left out by default (not found on the fund's page). */
export interface PortfolioPage<T> { items: T[]; total: number; unconfirmed_total?: number; next_offset: number | null }

export const fundraisingPortfolioApi = {
  /** The numbers and the activity verdict over every deal. `lists: false` leaves the deal and founder lists empty: the screen pages them with deals() and founders(). */
  async get(slug: string, signal?: AbortSignal, opts: { lists?: boolean } = {}): Promise<FundPortfolio> {
    const res = await apiJson<{ success: true; data: FundPortfolio }>(`/api/v1/fundraising/funds/${encodeURIComponent(slug)}/portfolio${opts.lists === false ? "?deals=0" : ""}`, { signal });
    return res.data;
  },
  /** The deals, 50 at a time: newest year first, the deals with no stated year last. */
  async deals(slug: string, offset: number, signal?: AbortSignal, includeUnconfirmed = false): Promise<PortfolioPage<PortfolioDeal>> {
    const res = await apiJson<{ success: true; data: PortfolioPage<PortfolioDeal> }>(`/api/v1/fundraising/funds/${encodeURIComponent(slug)}/portfolio/deals?limit=50&offset=${offset}${includeUnconfirmed ? "&include_unconfirmed=1" : ""}`, { signal });
    return res.data;
  },
  /** The founders (one per person), 50 at a time. */
  async founders(slug: string, offset: number, signal?: AbortSignal, includeUnconfirmed = false): Promise<PortfolioPage<OutreachFounder>> {
    const res = await apiJson<{ success: true; data: PortfolioPage<OutreachFounder> }>(`/api/v1/fundraising/funds/${encodeURIComponent(slug)}/portfolio/founders?limit=50&offset=${offset}${includeUnconfirmed ? "&include_unconfirmed=1" : ""}`, { signal });
    return res.data;
  },
  /** last_deal_year and the activity verdict for up to 200 funds, for the fund list. */
  async summary(fundIds: string[], signal?: AbortSignal): Promise<PortfolioSummaryItem[]> {
    const res = await apiJson<{ success: true; data: { items: PortfolioSummaryItem[] } }>(
      `/api/v1/fundraising/portfolio/summary?fund_ids=${encodeURIComponent(fundIds.join(","))}`,
      { signal },
    );
    return res.data.items;
  },
};
