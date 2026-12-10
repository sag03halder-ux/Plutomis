/**
 * Technologies a company mentions in a job post: a curated list of well-known B2B tools (this file) plus a generated catalogue of about
 * 11,000 more (lib/technology-catalog.ts). Pure.
 *
 * The curated list is deliberately conservative: names are matched as whole words in their usual capitalisation, and names that are also
 * ordinary words (Box, Drift, Segment, Clay, Apollo, Canvas, Zoom as a verb...) are left out, because a wrong "uses X" is worse than a
 * missing one. What it returns is "mentioned in the job post", not proof the company runs the tool.
 */

import { findCatalogMatches } from "./technology-catalog.js";

export interface Technology {
    name: string;
    category: string;
    /** Where it was seen: a job post ("job", also when missing) or the company's own website ("website"). */
    via?: "job" | "website";
}

type Entry = [name: string, category: string, aliases?: string[]];

const ENTRIES: Entry[] = [
    // CRM and sales
    ["Salesforce", "CRM", ["Salesforce.com", "SFDC"]], ["HubSpot", "CRM"], ["Pipedrive", "CRM"], ["Zoho CRM", "CRM"], ["Microsoft Dynamics", "CRM", ["Dynamics 365"]],
    ["Copper CRM", "CRM"], ["Close.com", "CRM"], ["Freshsales", "CRM"], ["Insightly", "CRM"], ["Monday.com", "Work management"], ["SugarCRM", "CRM"],
    ["Outreach.io", "Sales engagement"], ["Salesloft", "Sales engagement"], ["Apollo.io", "Sales intelligence"], ["ZoomInfo", "Sales intelligence"],
    ["LinkedIn Sales Navigator", "Sales intelligence", ["Sales Navigator"]], ["Gong.io", "Revenue intelligence"], ["Clari", "Revenue intelligence"],
    ["Seamless.AI", "Sales intelligence"], ["Lusha", "Sales intelligence"], ["Cognism", "Sales intelligence"], ["Lemlist", "Sales engagement"], ["Instantly.ai", "Sales engagement"],
    ["DocuSign", "Contracts"], ["PandaDoc", "Contracts"], ["Highspot", "Sales enablement"], ["Seismic", "Sales enablement"], ["Chorus.ai", "Revenue intelligence"],
    // Marketing
    ["Marketo", "Marketing automation", ["Adobe Marketo"]], ["Pardot", "Marketing automation", ["Marketing Cloud Account Engagement"]], ["Mailchimp", "Email marketing"],
    ["Klaviyo", "Email marketing"], ["ActiveCampaign", "Marketing automation"], ["Constant Contact", "Email marketing"], ["Braze", "Customer engagement"], ["Iterable", "Customer engagement"],
    ["SendGrid", "Email infrastructure"], ["Mailgun", "Email infrastructure"], ["Postmark", "Email infrastructure"], ["Customer.io", "Customer engagement"], ["Sendinblue", "Email marketing"], ["Brevo", "Email marketing"],
    ["Hootsuite", "Social media"], ["Sprout Social", "Social media"], ["Sprinklr", "Social media"], ["Semrush", "SEO"], ["SEMrush", "SEO"], ["Ahrefs", "SEO"], ["Moz", "SEO"],
    ["Google Analytics", "Analytics", ["GA4"]], ["Google Tag Manager", "Analytics"], ["Google Ads", "Advertising"], ["Facebook Ads", "Advertising", ["Meta Ads"]], ["LinkedIn Ads", "Advertising"],
    ["Google Search Console", "SEO"], ["Hotjar", "Analytics"], ["FullStory", "Analytics"], ["Optimizely", "Experimentation"], ["VWO", "Experimentation"], ["Unbounce", "Landing pages"], ["Instapage", "Landing pages"],
    ["Canva", "Design"], ["Figma", "Design"], ["Adobe Creative Suite", "Design", ["Adobe Creative Cloud"]], ["Photoshop", "Design"], ["Illustrator", "Design"], ["Adobe Analytics", "Analytics"],
    ["Mixpanel", "Product analytics"], ["Amplitude", "Product analytics"], ["Heap Analytics", "Product analytics"], ["PostHog", "Product analytics"], ["Pendo", "Product analytics"], ["Segment.io", "Customer data"], ["mParticle", "Customer data"],
    // Support and success
    ["Zendesk", "Support"], ["Intercom", "Support"], ["Freshdesk", "Support"], ["Help Scout", "Support"], ["Gorgias", "Support"], ["ServiceNow", "IT service management"], ["Gainsight", "Customer success"],
    ["Totango", "Customer success"], ["ChurnZero", "Customer success"], ["Front App", "Support"],
    // Ecommerce and payments
    ["Shopify", "Ecommerce"], ["Shopify Plus", "Ecommerce"], ["WooCommerce", "Ecommerce"], ["BigCommerce", "Ecommerce"], ["Magento", "Ecommerce"], ["Adobe Commerce", "Ecommerce"], ["Salesforce Commerce Cloud", "Ecommerce"],
    ["Amazon Seller Central", "Ecommerce"], ["Stripe", "Payments"], ["PayPal", "Payments"], ["Braintree", "Payments"], ["Adyen", "Payments"], ["Square POS", "Payments"], ["ReCharge", "Ecommerce"],
    ["Yotpo", "Ecommerce"], ["ShipStation", "Ecommerce"], ["ShipBob", "Ecommerce"],
    // CMS and web
    ["WordPress", "CMS"], ["Webflow", "CMS"], ["Squarespace", "CMS"], ["Wix", "CMS"], ["Drupal", "CMS"], ["Contentful", "CMS"], ["Sitecore", "CMS"], ["Adobe Experience Manager", "CMS"], ["Sanity.io", "CMS"],
    ["Cloudflare", "Infrastructure"], ["Vercel", "Infrastructure"], ["Netlify", "Infrastructure"], ["Heroku", "Infrastructure"], ["DigitalOcean", "Infrastructure"],
    // Collaboration and work
    ["Slack", "Collaboration"], ["Microsoft Teams", "Collaboration"], ["Notion", "Collaboration"], ["Asana", "Work management"], ["Trello", "Work management"], ["Jira", "Work management"], ["Confluence", "Collaboration"],
    ["ClickUp", "Work management"], ["Basecamp", "Work management"], ["Airtable", "Work management"], ["Smartsheet", "Work management"], ["Wrike", "Work management"], ["Google Workspace", "Collaboration", ["G Suite"]],
    ["Microsoft 365", "Collaboration", ["Office 365"]], ["Microsoft Excel", "Productivity"], ["Microsoft PowerPoint", "Productivity"], ["Google Sheets", "Productivity"], ["Zapier", "Automation"], ["Make.com", "Automation"], ["Workato", "Automation"],
    ["Calendly", "Scheduling"], ["Loom", "Collaboration"], ["Miro", "Collaboration"], ["Lucidchart", "Collaboration"],
    // Data and BI
    ["Tableau", "BI"], ["Power BI", "BI", ["PowerBI"]], ["Looker", "BI"], ["Looker Studio", "BI"], ["Metabase", "BI"], ["Domo", "BI"], ["Qlik", "BI"], ["Sisense", "BI"], ["Mode Analytics", "BI"],
    ["Snowflake", "Data warehouse"], ["BigQuery", "Data warehouse"], ["Redshift", "Data warehouse"], ["Databricks", "Data platform"], ["dbt", "Data transformation"], ["Fivetran", "Data integration"], ["Airbyte", "Data integration"],
    ["Airflow", "Data orchestration"], ["Kafka", "Data streaming"], ["Apache Spark", "Data processing"], ["Hadoop", "Data processing"], ["Elasticsearch", "Search"], ["MongoDB", "Database"], ["PostgreSQL", "Database", ["Postgres"]],
    ["MySQL", "Database"], ["Oracle Database", "Database"], ["Microsoft SQL Server", "Database", ["SQL Server"]], ["Redis", "Database"], ["Cassandra", "Database"], ["DynamoDB", "Database"], ["SQL", "Data"],
    ["Alteryx", "Data analytics"], ["SAS", "Data analytics"],
    // Cloud, devops, security
    ["AWS", "Cloud", ["Amazon Web Services"]], ["Azure", "Cloud", ["Microsoft Azure"]], ["Google Cloud", "Cloud", ["GCP", "Google Cloud Platform"]], ["Kubernetes", "Containers"], ["Docker", "Containers"], ["Terraform", "Infrastructure as code"],
    ["Ansible", "Infrastructure as code"], ["Jenkins", "CI/CD"], ["GitHub", "Developer tools"], ["GitLab", "Developer tools"], ["Bitbucket", "Developer tools"], ["CircleCI", "CI/CD"], ["GitHub Actions", "CI/CD"],
    ["Datadog", "Monitoring"], ["New Relic", "Monitoring"], ["Splunk", "Monitoring"], ["Grafana", "Monitoring"], ["Prometheus", "Monitoring"], ["PagerDuty", "Monitoring"], ["Sentry.io", "Monitoring"],
    ["Okta", "Identity"], ["Auth0", "Identity"], ["CrowdStrike", "Security"], ["Palo Alto Networks", "Security"], ["Splunk SIEM", "Security"], ["Snyk", "Security"], ["Wiz", "Security"], ["Tenable", "Security"],
    ["Twilio", "Communications"], ["Vonage", "Communications"], ["RingCentral", "Communications"], ["Five9", "Contact center"], ["Genesys", "Contact center"], ["Talkdesk", "Contact center"], ["Aircall", "Contact center"],
    ["Zoom", "Communications", ["Zoom Meetings", "Zoom Phone"]], ["Dialpad", "Communications"],
    // Languages and frameworks (for tools sold to developers)
    ["Python", "Language"], ["JavaScript", "Language"], ["TypeScript", "Language"], ["Java", "Language"], ["C#", "Language"], ["C++", "Language"], ["Golang", "Language"], ["Ruby on Rails", "Framework", ["Rails"]],
    ["PHP", "Language"], ["Scala", "Language"], ["Kotlin", "Language"], ["Rust", "Language"], ["React", "Framework", ["React.js", "ReactJS"]], ["Angular", "Framework"], ["Vue.js", "Framework", ["Vue"]],
    ["Next.js", "Framework"], ["Node.js", "Framework", ["NodeJS"]], ["Django", "Framework"], ["Flask", "Framework"], ["Spring Boot", "Framework"], [".NET", "Framework"], ["Laravel", "Framework"], ["GraphQL", "API"],
    ["TensorFlow", "Machine learning"], ["PyTorch", "Machine learning"], ["OpenAI", "AI"], ["ChatGPT", "AI"], ["LangChain", "AI"],
    // HR, finance, ERP
    ["Workday", "HR and finance"], ["SAP", "ERP"], ["Oracle NetSuite", "ERP", ["NetSuite"]], ["Oracle Fusion", "ERP"], ["Microsoft Dynamics 365", "ERP"], ["QuickBooks", "Accounting"], ["Xero", "Accounting"], ["Sage Intacct", "Accounting"],
    ["Bill.com", "Accounting"], ["Expensify", "Expenses"], ["Brex", "Expenses"], ["Coupa", "Procurement"], ["Concur", "Expenses", ["SAP Concur"]], ["Avalara", "Tax"], ["Stripe Billing", "Billing"],
    ["Chargebee", "Billing"], ["Zuora", "Billing"], ["BambooHR", "HR"], ["ADP", "Payroll"], ["Gusto", "Payroll"], ["Paychex", "Payroll"], ["Rippling", "HR"], ["Deel", "HR"], ["Paylocity", "Payroll"],
    ["Greenhouse", "Recruiting"], ["iCIMS", "Recruiting"], ["Workable", "Recruiting"], ["Ashby", "Recruiting"], ["SmartRecruiters", "Recruiting"], ["LinkedIn Recruiter", "Recruiting"],
    ["Culture Amp", "HR"], ["15Five", "HR"], ["Docebo", "Learning"], ["Cornerstone OnDemand", "Learning"], ["Coursera", "Learning"],
    // Industry systems
    ["Epic EHR", "Healthcare systems", ["Epic Systems"]], ["Cerner", "Healthcare systems"], ["athenahealth", "Healthcare systems"], ["Procore", "Construction"], ["Autodesk", "Design software"], ["AutoCAD", "Design software"],
    ["Revit", "Design software"], ["SolidWorks", "Design software"], ["Yardi", "Real estate"], ["AppFolio", "Real estate"], ["Buildium", "Real estate"], ["Toast POS", "Restaurants"], ["Clover POS", "Payments"],
    ["Veeva", "Life sciences"], ["Guidewire", "Insurance"], ["Applied Epic", "Insurance"], ["Duck Creek", "Insurance"], ["Salesforce Health Cloud", "CRM"],
];

const BY_TEXT = new Map<string, Technology>();
for (const [name, category, aliases] of ENTRIES) {
    for (const text of [name, ...(aliases ?? [])]) if (!BY_TEXT.has(text)) BY_TEXT.set(text, { name, category });
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// longest first, so "Microsoft Dynamics 365" is read before "Microsoft Dynamics" and "Google Cloud Platform" before "Google Cloud"
const TEXTS = [...BY_TEXT.keys()].sort((a, b) => b.length - a.length);
const MATCHER = new RegExp(`(?<![A-Za-z0-9])(${TEXTS.map(escapeRegex).join("|")})(?![A-Za-z0-9])`, "g");

export const TECHNOLOGY_COUNT = new Set([...BY_TEXT.values()].map((t) => t.name)).size;

/** Technologies of the curated list a text mentions, with where each first appears. */
export function findCuratedMatches(text: unknown): Array<{ tech: Technology; at: number }> {
    if (typeof text !== "string" || !text) return [];
    const found = new Map<string, { tech: Technology; at: number }>();
    for (const m of text.matchAll(MATCHER)) {
        const tech = BY_TEXT.get(m[1]);
        if (tech && !found.has(tech.name.toLowerCase())) found.set(tech.name.toLowerCase(), { tech, at: m.index ?? 0 });
    }
    return [...found.values()];
}

/**
 * The technologies a text mentions, in order of first mention, each once, at most `limit`. The curated list is read first (it knows
 * aliases and which ordinary words to leave out); the generated catalogue (lib/technology-catalog.ts) adds the long tail.
 */
export function findTechnologies(text: unknown, limit = 12): Technology[] {
    if (typeof text !== "string" || !text) return [];
    const found = new Map(findCuratedMatches(text).map((f) => [f.tech.name.toLowerCase(), f]));
    // a catalogue name the curated list already knows (as the tool or one of its aliases) is the same tool, not a second one
    for (const f of findCatalogMatches(text, limit)) if (!BY_TEXT.has(f.tech.name) && !found.has(f.tech.name.toLowerCase())) found.set(f.tech.name.toLowerCase(), f);
    return [...found.values()].sort((a, b) => a.at - b.at).slice(0, limit).map((f) => f.tech);
}
