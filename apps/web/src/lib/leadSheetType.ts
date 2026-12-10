export const LEAD_SHEET_TYPE = {
  LINKEDIN_SEARCH: "linkedin_search",
  SALES_NAVIGATOR: "sales_navigator",
  POST_ENGAGERS: "post_engagers",
  URL_SEARCH: "url_search",
  CUSTOM_LIST: "custom_list",
  INCOMING_INVITATIONS: "incoming_invitations",
  SENT_CONNECTION_REQUESTS: "sent_connection_requests",
  EXISTING_CONNECTIONS: "existing_connections",
  FEED_AUTOMATION: "feed_automation",
  SCHEDULED_POST_CAMPAIGNS: "scheduled_post_campaigns",
  ICP_DAILY: "icp_daily",
} as const;

export const CAMPAIGN_TYPES = [
  {
    value: "linkedin_search",
    label: "LinkedIn Search",
    description: "Outbound - Search results without existing connection",
  },
  {
    value: "sales_navigator",
    label: "Sales Navigator",
    description: "Outbound - Sales Navigator leads without existing connection",
  },
  {
    value: "url_search",
    label: "LinkedIn URL Search",
    description: "Outbound - Import specific LinkedIn search URL results",
  },
  {
    value: "icp_daily",
    label: "Daily ICP leads",
    description: "Outbound - New decision makers found for you every day, without existing connection",
  },
  {
    value: "existing_connections",
    label: "Existing Connections",
    description: "Inbound - Already connected contacts",
  },
  {
    value: "incoming_invitations",
    label: "Incoming Invitations",
    description: "Inbound - Accept and follow up on received requests",
  },
  {
    value: "sent_connection_requests",
    label: "Sent Connection Requests",
    description: "Inbound - Follow up with leads after invitation is accepted",
  },
  {
    value: "post_engagers",
    label: "Post Engagers",
    description: "Mixed - People who engaged with your posts",
  },
  {
    value: "feed_automation",
    label: "Feed Automation",
    description: "Mixed - People from feed engagement",
  },
  {
    value: "custom_list",
    label: "Custom List",
    description: "Mixed - CSV imported leads, may or may not be connected",
  },
  {
    value: "scheduled_post_campaigns",
    label: "Scheduled Post Campaigns",
    description: "Turn your LinkedIn posts into a lead generation machine",
  },
];

export const LEAD_SHEET_TYPE_LABELS: Record<string, string> = {
  [LEAD_SHEET_TYPE.LINKEDIN_SEARCH]: "LinkedIn Search",
  [LEAD_SHEET_TYPE.SALES_NAVIGATOR]: "Sales Navigator",
  [LEAD_SHEET_TYPE.POST_ENGAGERS]: "Post Engagers",
  [LEAD_SHEET_TYPE.URL_SEARCH]: "URL Search",
  [LEAD_SHEET_TYPE.CUSTOM_LIST]: "Custom List",
  [LEAD_SHEET_TYPE.INCOMING_INVITATIONS]: "Incoming Invitations",
  [LEAD_SHEET_TYPE.SENT_CONNECTION_REQUESTS]: "Sent Connection Requests",
  [LEAD_SHEET_TYPE.EXISTING_CONNECTIONS]: "Existing Connections",
  [LEAD_SHEET_TYPE.FEED_AUTOMATION]: "Feed Automation",
  [LEAD_SHEET_TYPE.SCHEDULED_POST_CAMPAIGNS]: "Scheduled Post Campaigns",
  [LEAD_SHEET_TYPE.ICP_DAILY]: "Daily ICP leads",
};

export function detectLeadSheetType(leadSheet: { type?: string; source_type?: string } | null | undefined): string | null {
  if (!leadSheet) return null;
  return leadSheet.source_type || leadSheet.type || null;
}

export function normalizeLeadSheetType(type: string | null | undefined): string | null {
  if (!type) return null;
  if (type === "linkedin_url_search") return "url_search";
  return type;
}

interface Campaign {
  source_type?: string;
  lead_sheet_type?: string;
}

interface LeadSheet {
  source_type?: string;
  type?: string;
}

export function getEffectiveCampaignType(
  campaign: Campaign | null | undefined,
  leadSheet: LeadSheet | null | undefined,
): string {
  if (campaign?.source_type) {
    return normalizeLeadSheetType(campaign.source_type) || campaign.source_type;
  }
  if (campaign?.lead_sheet_type) {
    return normalizeLeadSheetType(campaign.lead_sheet_type) || campaign.lead_sheet_type;
  }
  if (leadSheet?.source_type) {
    return normalizeLeadSheetType(leadSheet.source_type) || leadSheet.source_type;
  }
  if (leadSheet?.type) {
    return normalizeLeadSheetType(leadSheet.type) || leadSheet.type;
  }
  return "linkedin_search";
}

export function getCampaignTypeInfo(type: string) {
  const normalized = normalizeLeadSheetType(type) || type;
  return CAMPAIGN_TYPES.find((t) => t.value === normalized) || CAMPAIGN_TYPES[0];
}

export function isInboundCampaignType(type: string): boolean {
  const normalized = normalizeLeadSheetType(type) || type;
  return ["incoming_invitations", "scheduled_post_campaigns"].includes(normalized);
}

export function isExistingConnectionsCampaignType(type: string): boolean {
  const normalized = normalizeLeadSheetType(type) || type;
  return normalized === LEAD_SHEET_TYPE.EXISTING_CONNECTIONS;
}

export function filterFlowStepsByCampaignType(steps: { id: string }[], effectiveType: string): { id: string }[] {
  const type = normalizeLeadSheetType(effectiveType) || effectiveType;
  const isOutboundOrMixed = [
    "linkedin_search",
    "sales_navigator",
    "url_search",
    "icp_daily",
    "post_engagers",
    "feed_automation",
    "custom_list",
  ].includes(type);
  const canConfigureWithdraw = [
    "linkedin_search",
    "sales_navigator",
    "url_search",
    "icp_daily",
    "post_engagers",
    "feed_automation",
    "custom_list",
    "sent_connection_requests",
  ].includes(type);
  const showAcceptIncoming = isInboundCampaignType(type);

  return steps.filter((step) => {
    if (step.id === "connection" || step.id === "send_inmail") {
      return isOutboundOrMixed;
    }
    if (step.id === "withdraw_request") {
      return canConfigureWithdraw;
    }
    if (step.id === "accept_incoming") {
      return showAcceptIncoming;
    }
    return true;
  });
}

export function isTargetingLeadSheet(
  entity: { id?: string; _isLeadSheet?: boolean; $collectionId?: string; source_type?: string; type?: string; status?: string } | null | undefined,
  explicit?: boolean,
): boolean {
  if (explicit === true) return true;
  if (explicit === false) return false;
  if (!entity?.id) return false;
  if (entity._isLeadSheet === true) return true;
  const col = entity.$collectionId;
  if (col === "lead_sheets") return true;
  const st = entity.source_type || entity.type;
  if (st && Object.values(LEAD_SHEET_TYPE).includes(st as typeof LEAD_SHEET_TYPE[keyof typeof LEAD_SHEET_TYPE])) return true;
  return entity.status === undefined || entity.status === null;
}

export function getLeadSheetTypeLabel(type: string): string {
  return LEAD_SHEET_TYPE_LABELS[type] || "Unknown";
}

export function requiresConnectionCheck(type: string): boolean {
  return (
    type === LEAD_SHEET_TYPE.POST_ENGAGERS ||
    type === LEAD_SHEET_TYPE.FEED_AUTOMATION ||
    type === LEAD_SHEET_TYPE.CUSTOM_LIST
  );
}

export function isInboundType(type: string): boolean {
  return (
    type === LEAD_SHEET_TYPE.EXISTING_CONNECTIONS ||
    type === LEAD_SHEET_TYPE.INCOMING_INVITATIONS
  );
}

export function isMixedType(type: string): boolean {
  const normalized = normalizeLeadSheetType(type);
  return (
    normalized === LEAD_SHEET_TYPE.POST_ENGAGERS ||
    normalized === LEAD_SHEET_TYPE.FEED_AUTOMATION ||
    normalized === LEAD_SHEET_TYPE.CUSTOM_LIST
  );
}

export function isOutboundType(type: string): boolean {
  const normalized = normalizeLeadSheetType(type);
  return (
    normalized === LEAD_SHEET_TYPE.LINKEDIN_SEARCH ||
    normalized === LEAD_SHEET_TYPE.SALES_NAVIGATOR ||
    normalized === LEAD_SHEET_TYPE.URL_SEARCH ||
    normalized === LEAD_SHEET_TYPE.ICP_DAILY
  );
}
