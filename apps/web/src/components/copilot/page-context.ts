import type { PageContext } from "@/lib/api/agent-api";

/** The closed list of screens Pluto can be told about (same names as the server's PAGE_NAMES). */
const ROUTES: [RegExp, string][] = [
  [/^\/$|^\/dashboard|^\/today/, "dashboard"],
  [/^\/campaigndetails/, "campaign"],
  [/^\/campaigns/, "campaigns"],
  [/^\/lists\/[^/]+|^\/lead-sheets\/[^/]+/, "lead_sheet"],
  [/^\/lists|^\/leads/, "lead_sheets"],
  [/^\/crm\/people\/[^/]+/, "lead"],
  [/^\/people|^\/crm/, "people"],
  [/^\/templates|^\/message-library/, "templates"],
  [/^\/docs\/[^/]+/, "doc"],
  [/^\/docs/, "docs"],
  [/^\/bot/, "bot"],
  [/^\/calendar/, "calendar"],
  [/^\/funnels/, "funnel"],
  [/^\/tasks/, "tasks"],
  [/^\/messages|^\/inbox/, "messages"],
  [/^\/meeting-notes/, "meeting_notes"],
  [/^\/settings/, "settings"],
  [/^\/content-automation|^\/trends|^\/feed-automation/, "content_automation"],
  [/^\/posts|^\/scheduled-posts|^\/generated-posts/, "posts"],
  [/^\/files/, "files"],
  [/^\/copilot/, "copilot"],
];

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Which screen, and which record the URL itself names (a campaign page, a lead sheet, a doc, a person). Structured fields only. */
export function contextFromLocation(pathname: string, search: string): PageContext {
  const page = ROUTES.find(([re]) => re.test(pathname))?.[1] ?? "other";
  const ctx: PageContext = { page };
  const params = new URLSearchParams(search);
  const seg = pathname.split("/").filter(Boolean);
  const set = (type: string, id: string | null | undefined) => {
    if (id && ID.test(id)) {
      ctx.entity_type = type;
      ctx.entity_id = id;
    }
  };
  if (page === "campaign") set("campaign", (params.get("id") ?? "").split("/")[0]); // ?id=<campaign>/<tab>
  else if (page === "lead_sheet") set("lead_sheet", seg[1]);
  else if (page === "doc") set("doc", seg[1]);
  else if (page === "lead") set("person", seg[2]);
  else if (page === "meeting_notes" && seg[1]) set("meeting_note", seg[1]);
  else if (page === "templates") set("template", params.get("template"));
  return ctx;
}
