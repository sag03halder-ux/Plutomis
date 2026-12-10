/**
 * Technologies a company's own website runs, found from the scripts, widgets and plugins its home page loads. Pure.
 *
 * This is the same evidence tools like Wappalyzer and BuiltWith use, and it is stronger than a job post, which only names a tool in
 * passing. It shows what the website loads, not everything the company uses: a company can run HubSpot for email and never put its
 * script on the site. So a hit is real and a miss means nothing. Each signature is a domain or file name the tool serves its code
 * from, never a plain word, so a page that merely mentions a tool does not match.
 */
import type { Technology } from "./technologies.js";

type Signature = [name: string, category: string, pattern: RegExp];

const SIGNATURES: Signature[] = [
    // CRM, marketing automation, sales intelligence
    ["HubSpot", "CRM", /js\.hs-scripts\.com|js\.hsforms\.net|js\.hs-analytics\.net|js\.hsleadflows\.net|hbspt\.forms|js\.usemessages\.com/i],
    ["Salesforce", "CRM", /webto\.salesforce\.com|salesforceliveagent|\.force\.com\/|salesforce-sites\.com/i],
    ["Pardot", "Marketing automation", /pi\.pardot\.com|cdn\.pardot\.com|pd\.pardot\.com/i],
    ["Marketo", "Marketing automation", /munchkin\.marketo\.net|mktoforms2|app-[a-z0-9]+\.marketo\.com/i],
    ["ActiveCampaign", "Marketing automation", /trackcmp\.net|activehosted\.com|prism\.app-us1\.com/i],
    ["Mailchimp", "Email marketing", /chimpstatic\.com|list-manage\.com\/subscribe|mc\.us\d+\.list-manage/i],
    ["Klaviyo", "Email marketing", /static\.klaviyo\.com|a\.klaviyo\.com|klaviyo\.com\/onsite/i],
    ["ZoomInfo", "Sales intelligence", /ws\.zoominfo\.com|js\.zi-scripts\.com/i],
    ["Clearbit", "Sales intelligence", /tag\.clearbitscripts\.com|reveal\.clearbit\.com/i],
    ["6sense", "Sales intelligence", /j\.6sc\.co|b\.6sc\.co/i],
    ["Demandbase", "Sales intelligence", /tag\.demandbase\.com|scripts\.demandbase\.com/i],
    ["Leadfeeder", "Sales intelligence", /lftracker_v1|sc\.lfeeder\.com/i],
    ["Apollo", "Sales intelligence", /assets\.apollo\.io\/micro\/website-tracker/i],
    // Chat and support
    ["Intercom", "Support", /widget\.intercom\.io|js\.intercomcdn\.com|intercomsettings/i],
    ["Drift", "Conversational marketing", /js\.driftt\.com|drift\.com\/include|driftt\.com\/\w/i],
    ["Zendesk", "Support", /static\.zdassets\.com|ekr\.zdassets\.com|zendesk\.com\/embeddable/i],
    ["Freshworks", "Support", /widget\.freshworks\.com|wchat\.freshchat\.com|freshdesk\.com\/widget/i],
    ["Crisp", "Support", /client\.crisp\.chat/i],
    ["Tidio", "Support", /code\.tidio\.co/i],
    ["LiveChat", "Support", /cdn\.livechatinc\.com|livechatinc\.com\/tracking/i],
    ["Tawk.to", "Support", /embed\.tawk\.to/i],
    ["Gorgias", "Support", /config\.gorgias\.chat|gorgias\.chat/i],
    ["HelpScout", "Support", /beacon-v2\.helpscout\.net|d3hb14vkzrxvla\.cloudfront\.net/i],
    // Analytics and testing
    ["Google Analytics", "Analytics", /googletagmanager\.com\/gtag\/js\?id=(G|UA|AW)-|google-analytics\.com\/(analytics|ga)\.js|gtag\(\s*['"]config['"]\s*,\s*['"](G|UA)-/i],
    ["Google Tag Manager", "Analytics", /googletagmanager\.com\/gtm\.js/i],
    ["Segment", "Customer data", /cdn\.segment\.com\/analytics\.js|cdn\.segment\.io/i],
    ["Mixpanel", "Product analytics", /cdn\.mxpnl\.com|cdn\.mixpanel\.com|mixpanel\.init\(/i],
    ["Amplitude", "Product analytics", /cdn\.amplitude\.com|amplitude\.getInstance/i],
    ["PostHog", "Product analytics", /(us|eu)\.i\.posthog\.com|app\.posthog\.com|posthog\.init\(/i],
    ["Heap", "Product analytics", /cdn\.heapanalytics\.com|heap\.load\(/i],
    ["Pendo", "Product analytics", /cdn\.pendo\.io/i],
    ["Hotjar", "Analytics", /static\.hotjar\.com|script\.hotjar\.com/i],
    ["FullStory", "Analytics", /edge\.fullstory\.com|fullstory\.com\/s\/fs\.js/i],
    ["Microsoft Clarity", "Analytics", /www\.clarity\.ms\/tag|clarity\.ms\/s\//i],
    ["Plausible", "Analytics", /plausible\.io\/js/i],
    ["Optimizely", "Experimentation", /cdn\.optimizely\.com/i],
    ["VWO", "Experimentation", /dev\.visualwebsiteoptimizer\.com/i],
    // Advertising pixels
    ["Meta Pixel", "Advertising", /connect\.facebook\.net\/[a-z_]+\/fbevents\.js|fbq\(\s*['"]init['"]/i],
    ["LinkedIn Insight Tag", "Advertising", /snap\.licdn\.com\/li\.lms-analytics|_linkedin_partner_id/i],
    ["TikTok Pixel", "Advertising", /analytics\.tiktok\.com\/i18n\/pixel/i],
    // Ecommerce, payments, scheduling, forms
    ["Shopify", "Ecommerce", /cdn\.shopify\.com|myshopify\.com|shopify\.theme/i],
    ["WooCommerce", "Ecommerce", /wp-content\/plugins\/woocommerce|woocommerce_params/i],
    ["BigCommerce", "Ecommerce", /cdn\d*\.bigcommerce\.com|bigcommerce\.com\/s-/i],
    ["Magento", "Ecommerce", /static\/version\d+\/frontend\/|mage\/cookies|magento_/i],
    ["Yotpo", "Ecommerce", /staticw2\.yotpo\.com|cdn-widgetsrepository\.yotpo\.com/i],
    ["ReCharge", "Ecommerce", /rechargecdn\.com|rechargepayments\.com/i],
    ["Stripe", "Payments", /js\.stripe\.com/i],
    ["PayPal", "Payments", /paypal\.com\/sdk\/js|paypalobjects\.com\/api/i],
    ["Square", "Payments", /web\.squarecdn\.com|squareup\.com\/appointments|squareupsandbox\.com/i],
    ["Calendly", "Scheduling", /assets\.calendly\.com|calendly\.com\/[a-z0-9_-]+\/[a-z0-9_-]/i],
    ["Acuity Scheduling", "Scheduling", /acuityscheduling\.com|squarespacescheduling\.com/i],
    ["Typeform", "Forms", /embed\.typeform\.com|typeform\.com\/to\//i],
    ["Jotform", "Forms", /jotform\.com\/(jsform|form)\//i],
    // Website platforms
    ["WordPress", "CMS", /\/wp-content\/|\/wp-includes\//i],
    ["Wix", "Website builder", /static\.parastorage\.com|static\.wixstatic\.com|wix-code-sdk/i],
    ["Squarespace", "Website builder", /static1\.squarespace\.com|squarespace-cdn\.com|assets\.squarespace\.com/i],
    ["Webflow", "Website builder", /assets\.website-files\.com|cdn\.prod\.website-files\.com|data-wf-site/i],
    ["Framer", "Website builder", /framerusercontent\.com|framer\.com\/m\//i],
    ["HubSpot CMS", "CMS", /hs-sites\.com|hubspotusercontent\d*\.net|hs_cos_wrapper/i],
    // Consent
    ["OneTrust", "Compliance", /cdn\.cookielaw\.org|onetrust\.com\/consent/i],
    ["Cookiebot", "Compliance", /consent\.cookiebot\.com/i],
];

export const SITE_TECHNOLOGY_COUNT = SIGNATURES.length;

/** The technologies a page's HTML loads, in the order of the list above, at most `limit`. */
export function findSiteTechnologies(html: unknown, limit = 12): Technology[] {
    if (typeof html !== "string" || !html) return [];
    const found: Technology[] = [];
    for (const [name, category, pattern] of SIGNATURES) {
        if (pattern.test(html)) found.push({ name, category, via: "website" });
        if (found.length >= limit) break;
    }
    return found;
}
