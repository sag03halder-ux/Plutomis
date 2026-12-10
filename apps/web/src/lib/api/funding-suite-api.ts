/**
 * The Funding suite switch for the current workspace (api-server routes/funding-suite). `enabled: false` means the suite is not offered: the app is as it was.
 * The workspace goes in the x-workspace-id header that apiJson adds.
 */
import { apiJson } from "./http";

export interface FundingSuiteStatus {
  enabled: boolean;
}

export const getFundingSuiteStatus = async (signal?: AbortSignal): Promise<FundingSuiteStatus> =>
  (await apiJson<{ success: true; data: FundingSuiteStatus }>("/api/v1/funding/suite", { signal })).data;
