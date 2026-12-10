/** Turns the "Daily ICP leads" form into the icp_config the API expects, or says what is wrong. Same limits as the server. */

export interface IcpFormValues {
  jobKeywords: string;
  titles: string;
  industries: string;
  headcountMin: string;
  headcountMax: string;
  dailyTarget: string;
  /** Where the leads come from: companies hiring (on unless switched off), people who posted about the problem, people who know you and changed jobs. */
  useHiring: boolean;
  usePosts: boolean;
  postPhrases: string;
  useChampions: boolean;
}

export interface IcpConfig {
  job_keywords: string[];
  decision_maker_titles?: string[];
  industries?: string[];
  headcount_min?: number;
  headcount_max?: number;
  daily_target: number;
  sources?: { hiring?: boolean; posts?: boolean; champions?: boolean };
  post_keywords?: string[];
}

export const EMPTY_ICP_FORM: IcpFormValues = { jobKeywords: "", titles: "", industries: "", headcountMin: "", headcountMax: "", dailyTarget: "14", useHiring: true, usePosts: false, postPhrases: "", useChampions: false };

const splitList = (value: string) => value.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);

function wholeNumber(value: string, label: string, min: number, max: number): number | string | undefined {
  const text = value.trim();
  if (!text) return undefined;
  const n = Number(text);
  if (!Number.isInteger(n) || n < min || n > max) return `${label} must be a whole number from ${min} to ${max}`;
  return n;
}

export function buildIcpConfig(form: IcpFormValues): { config: IcpConfig } | { error: string } {
  const useHiring = form.useHiring !== false;
  if (!useHiring && !form.usePosts && !form.useChampions) return { error: "Choose at least one place to find leads" };
  const jobKeywords = splitList(form.jobKeywords);
  if (useHiring && jobKeywords.length === 0) return { error: "Add at least one job title that signals a buyer, for example head of sales" };
  if (jobKeywords.length > 5) return { error: "Use up to 5 job titles" };
  if (jobKeywords.some((k) => k.length < 2 || k.length > 80)) return { error: "Each job title must be 2 to 80 characters" };

  const postPhrases = splitList(form.postPhrases ?? "");
  if (form.usePosts && postPhrases.length === 0) return { error: "Add at least one phrase people write when they have the problem, for example outbound is not working" };
  if (postPhrases.length > 5) return { error: "Use up to 5 phrases" };
  if (postPhrases.some((p) => p.length < 3 || p.length > 80)) return { error: "Each phrase must be 3 to 80 characters" };

  const titles = splitList(form.titles);
  if (titles.length > 12) return { error: "Use up to 12 decision maker titles" };
  if (titles.some((t) => t.length < 2 || t.length > 60)) return { error: "Each decision maker title must be 2 to 60 characters" };
  const industries = splitList(form.industries);
  if (industries.length > 10) return { error: "Use up to 10 industries" };
  if (industries.some((i) => i.length < 2 || i.length > 80)) return { error: "Each industry must be 2 to 80 characters" };

  const min = wholeNumber(form.headcountMin, "Minimum employees", 1, 1_000_000);
  const max = wholeNumber(form.headcountMax, "Maximum employees", 1, 1_000_000);
  if (typeof min === "string") return { error: min };
  if (typeof max === "string") return { error: max };
  if (min !== undefined && max !== undefined && min > max) return { error: "Minimum employees must not be above the maximum" };
  const target = wholeNumber(form.dailyTarget, "Leads per day", 1, 50);
  if (typeof target === "string") return { error: target };

  return {
    config: {
      job_keywords: jobKeywords,
      ...(titles.length ? { decision_maker_titles: titles } : {}),
      ...(industries.length ? { industries } : {}),
      ...(min !== undefined ? { headcount_min: min } : {}),
      ...(max !== undefined ? { headcount_max: max } : {}),
      daily_target: target ?? 14,
      // only what differs from the default (hiring only), so a sheet that keeps the default is saved exactly as before
      ...(!useHiring || form.usePosts || form.useChampions
        ? { sources: { ...(!useHiring ? { hiring: false } : {}), ...(form.usePosts ? { posts: true } : {}), ...(form.useChampions ? { champions: true } : {}) } }
        : {}),
      ...(postPhrases.length ? { post_keywords: postPhrases } : {}),
    },
  };
}

/** The form values for an ICP already saved on a sheet (the reverse of buildIcpConfig). */
export function icpToForm(config: Partial<IcpConfig> | null | undefined): IcpFormValues {
  if (!config) return { ...EMPTY_ICP_FORM };
  return {
    jobKeywords: (config.job_keywords ?? []).join(", "),
    titles: (config.decision_maker_titles ?? []).join(", "),
    industries: (config.industries ?? []).join(", "),
    headcountMin: config.headcount_min !== undefined ? String(config.headcount_min) : "",
    headcountMax: config.headcount_max !== undefined ? String(config.headcount_max) : "",
    dailyTarget: String(config.daily_target ?? 14),
    useHiring: config.sources?.hiring !== false,
    usePosts: config.sources?.posts === true,
    postPhrases: (config.post_keywords ?? []).join(", "),
    useChampions: config.sources?.champions === true,
  };
}

/** The parts of an ICP the suggestion can fill in. */
export type IcpSuggestion = Partial<Pick<IcpConfig, "job_keywords" | "decision_maker_titles" | "industries" | "headcount_min" | "headcount_max">>;

/** Puts a suggestion into the form. Only what the suggestion has is replaced, so what the user already typed is kept otherwise. */
export function applySuggestion(form: IcpFormValues, suggestion: IcpSuggestion | null | undefined): IcpFormValues {
  if (!suggestion) return form;
  const next = { ...form };
  if (suggestion.job_keywords?.length) next.jobKeywords = suggestion.job_keywords.join(", ");
  if (suggestion.decision_maker_titles?.length) next.titles = suggestion.decision_maker_titles.join(", ");
  if (suggestion.industries?.length) next.industries = suggestion.industries.join(", ");
  if (suggestion.headcount_min !== undefined) next.headcountMin = String(suggestion.headcount_min);
  if (suggestion.headcount_max !== undefined) next.headcountMax = String(suggestion.headcount_max);
  return next;
}
