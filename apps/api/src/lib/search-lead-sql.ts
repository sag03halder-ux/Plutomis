/**
 * The one definition of how a lead becomes a search_index row, as SQL. The nightly reconcile (search-index.service.ts),
 * the incremental indexer and indexLead (search-leads.service.ts) all run this same SELECT, so a lead looks the same
 * however it got indexed.
 *
 *   title  the full name
 *   body   (parts joined by ' | ', so a result can show its first parts as a subtitle) headline, occupation, company, industry, location, email, website domain, LinkedIn slug, campaign name,
 *          lead sheet name, status, score grade (this is what FULLTEXT and "Founder" / "Acme" / an email find)
 *   tags   "status, grade" (the small label shown next to a result)
 *   href   the lead sheet the lead lives in: leads have no page of their own
 *
 * Every join is bound to t.workspace_id, so a campaign, sheet or score of another workspace can never leak into a row.
 */

/** Alias t = leads or people. The slug is what follows /in/ in a LinkedIn profile URL, without path, query or fragment. */
export const PROFILE_SLUG_SQL = `IF(t.profile_url LIKE '%/in/%', SUBSTRING_INDEX(SUBSTRING_INDEX(SUBSTRING_INDEX(SUBSTRING_INDEX(t.profile_url, '/in/', -1), '/', 1), '?', 1), '#', 1), NULL)`;

export const LEAD_JOINS = `LEFT JOIN campaigns c ON c.id = t.campaign_id AND c.workspace_id = t.workspace_id
  LEFT JOIN lead_sheets lsh ON lsh.id = t.lead_sheet_id AND lsh.workspace_id = t.workspace_id
  LEFT JOIN lead_scores sc ON sc.lead_id = t.id AND sc.workspace_id = t.workspace_id`;

/** Columns: workspace_id, entity_type, entity_id, title, title_norm, body, tags, href (the order of the INSERT in upsertBatch). */
export const LEAD_SELECT = `t.workspace_id, 'lead', t.id, LEFT(t.name, 500), LOWER(TRIM(LEFT(t.name, 255))),
  NULLIF(TRIM(CONCAT_WS(' | ', t.headline, IF(t.occupation = t.headline, NULL, t.occupation), t.current_company, t.industry, t.location, t.email,
    COALESCE(NULLIF(t.primary_domain, ''), t.company_website), ${PROFILE_SLUG_SQL}, c.name, lsh.name, t.status, sc.score_grade)), ''),
  NULLIF(LEFT(CONCAT_WS(', ', t.status, sc.score_grade), 500), ''),
  CONCAT('/lead-sheets/', t.lead_sheet_id)`;

/** A lead is indexable when it has a workspace and a name. */
export const LEAD_LIVE = "t.workspace_id IS NOT NULL AND t.name IS NOT NULL AND t.name <> ''";
