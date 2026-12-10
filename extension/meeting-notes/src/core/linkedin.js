// What kind of LinkedIn page an address is, read from the ADDRESS ONLY (never from the page). Pure, no chrome.* calls, so it runs under
// node:test. The server has the same rules (api-server lib/linkedin-page.ts); both are tested against test/fixtures/linkedin-pages.json.
//
// Kinds:
//   profile          linkedin.com/in/<public id>               one person, matched by public identifier
//   sales_profile    linkedin.com/sales/lead/<id>,...           one person in Sales Navigator, matched by LinkedIn member id
//   search_people    linkedin.com/search/results/people/?...    a people search
//   sales_search     linkedin.com/sales/search/people?...       a Sales Navigator lead search
//   sales_list       linkedin.com/sales/lists/people/<id>       a Sales Navigator lead list
//   post             linkedin.com/posts/...-activity-<n>-... or /feed/update/urn:li:activity:<n>   reactions and comments of a post
//   event            linkedin.com/events/<slug or id>/...       attendees of an event
//   company_people   linkedin.com/company/<slug>/people/        people who list the company
//   other            any other LinkedIn page
// Anything that is not https://(www.)linkedin.com is null.

export const BULK_KINDS = ["search_people", "sales_search", "sales_list", "post", "event", "company_people"];
export const PERSON_KINDS = ["profile", "sales_profile"];

const KIND_LABELS = {
  profile: "LinkedIn profile",
  sales_profile: "Sales Navigator lead",
  search_people: "LinkedIn people search",
  sales_search: "Sales Navigator search",
  sales_list: "Sales Navigator lead list",
  post: "Reactions and comments of a post",
  event: "Event attendees",
  company_people: "People at a company",
  other: "LinkedIn page",
};

export function kindLabel(kind) {
  return KIND_LABELS[kind] ?? "Page";
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** { kind, url, publicId?, memberId?, activityId?, listId?, slug? } or null when the address is not LinkedIn. */
export function classifyLinkedInUrl(raw) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 4000) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  if (host !== "linkedin.com" && host !== "www.linkedin.com") return null;
  const path = u.pathname.replace(/\/{2,}/g, "/");
  const parts = path.split("/").filter(Boolean);
  const base = `https://www.linkedin.com${path}`;
  const p0 = (parts[0] ?? "").toLowerCase();
  const p1 = (parts[1] ?? "").toLowerCase();

  if (p0 === "in" && parts[1]) {
    const publicId = safeDecode(parts[1]).trim().toLowerCase();
    if (!publicId || publicId.length > 200) return { kind: "other", url: base };
    return { kind: "profile", url: `https://www.linkedin.com/in/${encodeURIComponent(publicId)}/`, publicId };
  }
  if (p0 === "sales" && (p1 === "lead" || p1 === "people") && parts[2]) {
    const memberId = safeDecode(parts[2]).split(",")[0].trim();
    if (/^[A-Za-z0-9_-]{10,80}$/.test(memberId)) return { kind: "sales_profile", url: `https://www.linkedin.com/sales/lead/${parts[2]}`, memberId };
    return { kind: "other", url: base };
  }
  if (p0 === "sales" && p1 === "search" && (parts[2] ?? "").toLowerCase() === "people") {
    // the search itself lives in the query string (or, in some versions, the fragment): keep both, the server reads them
    return { kind: "sales_search", url: `https://www.linkedin.com/sales/search/people${u.search}${u.hash}` };
  }
  if (p0 === "sales" && p1 === "lists" && (parts[2] ?? "").toLowerCase() === "people" && parts[3]) {
    const listId = parts[3];
    if (/^[A-Za-z0-9_-]{1,80}$/.test(listId)) return { kind: "sales_list", url: `https://www.linkedin.com/sales/lists/people/${listId}${u.search}`, listId };
  }
  if (p0 === "search" && p1 === "results" && (parts[2] ?? "").toLowerCase() === "people") {
    return { kind: "search_people", url: `https://www.linkedin.com/search/results/people/${u.search}` };
  }
  if (p0 === "posts" && parts[1]) {
    const m = /activity-(\d{10,25})/.exec(parts[1]);
    if (m) return { kind: "post", url: `https://www.linkedin.com/posts/${parts[1]}/`, activityId: m[1] };
  }
  if (p0 === "feed" && p1 === "update" && parts[2]) {
    const m = /urn:li:(?:activity|ugcPost|share):(\d{10,25})/.exec(safeDecode(parts[2]));
    if (m) return { kind: "post", url: `https://www.linkedin.com/feed/update/urn:li:activity:${m[1]}/`, activityId: m[1] };
  }
  if (p0 === "events" && parts[1]) {
    const slug = parts[1];
    if (/^[A-Za-z0-9_-]{1,200}$/.test(slug)) return { kind: "event", url: `https://www.linkedin.com/events/${slug}/`, slug };
  }
  if (p0 === "company" && parts[1] && (parts[2] ?? "").toLowerCase() === "people") {
    const slug = safeDecode(parts[1]).toLowerCase();
    if (/^[\p{L}\p{N}_.-]{1,200}$/u.test(slug)) return { kind: "company_people", url: `https://www.linkedin.com/company/${encodeURIComponent(slug)}/people/${u.search}`, slug };
  }
  return { kind: "other", url: base };
}
