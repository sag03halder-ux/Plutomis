/**
 * Phase 9.5.2 — Built-in RSS feed catalog.
 *
 * Key = source_type value stored in `trend_monitors.sources` JSON array.
 * When the aggregation service sees a source type that starts with "feed:", it
 * looks up the URL here and fetches it as a regular RSS feed.
 *
 * Format: { url, label, category, description }
 * Categories: tech | ai | developer | business | finance | science | general | social | security
 */
export const FEED_CATALOG = {
    // ── TECH & STARTUPS ────────────────────────────────────────────────────────
    "feed:techcrunch": {
        url: "https://techcrunch.com/feed/",
        label: "TechCrunch",
        category: "tech",
        description: "Startup & tech news",
    },
    "feed:theverge": {
        url: "https://www.theverge.com/rss/index.xml",
        label: "The Verge",
        category: "tech",
        description: "Technology, science, art, culture",
    },
    "feed:arstechnica": {
        url: "https://feeds.arstechnica.com/arstechnica/index",
        label: "Ars Technica",
        category: "tech",
        description: "In-depth tech & science reporting",
    },
    "feed:wired": {
        url: "https://www.wired.com/feed/rss",
        label: "Wired",
        category: "tech",
        description: "Tech culture, business, science",
    },
    "feed:zdnet": {
        url: "https://www.zdnet.com/news/rss.xml",
        label: "ZDNet",
        category: "tech",
        description: "Enterprise tech & software",
    },
    "feed:techradar": {
        url: "https://www.techradar.com/rss",
        label: "TechRadar",
        category: "tech",
        description: "Gadgets, phones, how-to",
    },
    "feed:engadget": {
        url: "https://www.engadget.com/rss.xml",
        label: "Engadget",
        category: "tech",
        description: "Gadgets, gaming, entertainment",
    },
    "feed:cnet": {
        url: "https://www.cnet.com/rss/news/",
        label: "CNET",
        category: "tech",
        description: "Consumer tech & product reviews",
    },
    "feed:mashable": {
        url: "https://mashable.com/feeds/rss",
        label: "Mashable",
        category: "tech",
        description: "Tech, culture, entertainment",
    },
    "feed:venturebeat": {
        url: "https://venturebeat.com/feed/",
        label: "VentureBeat",
        category: "tech",
        description: "AI, VB, gaming, enterprise",
    },
    // ── AI / MACHINE LEARNING ─────────────────────────────────────────────────
    "feed:mit_tech_review": {
        url: "https://www.technologyreview.com/feed/",
        label: "MIT Tech Review",
        category: "ai",
        description: "AI, biotech, computing research",
    },
    "feed:huggingface": {
        url: "https://huggingface.co/blog/feed.xml",
        label: "Hugging Face Blog",
        category: "ai",
        description: "Open-source ML models & tools",
    },
    "feed:analytics_vidhya": {
        url: "https://www.analyticsvidhya.com/feed/",
        label: "Analytics Vidhya",
        category: "ai",
        description: "Data science & ML tutorials",
    },
    "feed:towards_data_science": {
        url: "https://towardsdatascience.com/feed",
        label: "Towards Data Science",
        category: "ai",
        description: "ML & AI articles on Medium",
    },
    "feed:infoq_ai": {
        url: "https://feed.infoq.com/ai",
        label: "InfoQ AI",
        category: "ai",
        description: "Software development & AI",
    },
    "feed:deeplearning_ai": {
        url: "https://www.deeplearning.ai/the-batch/feed/",
        label: "The Batch (DeepLearning.AI)",
        category: "ai",
        description: "Weekly AI news & insights",
    },
    "feed:ai_news": {
        url: "https://www.artificialintelligence-news.com/feed/",
        label: "AI Business News",
        category: "ai",
        description: "Artificial intelligence industry",
    },
    "feed:import_ai": {
        url: "https://importai.substack.com/feed",
        label: "Import AI Newsletter",
        category: "ai",
        description: "AI research & policy (Substack)",
    },
    // ── DEVELOPER / ENGINEERING ────────────────────────────────────────────────
    "feed:devto": {
        url: "https://dev.to/feed",
        label: "Dev.to",
        category: "developer",
        description: "Community dev articles",
    },
    "feed:hashnode": {
        url: "https://hashnode.com/feed",
        label: "Hashnode",
        category: "developer",
        description: "Developer blogging platform",
    },
    "feed:lobsters": {
        url: "https://lobste.rs/rss",
        label: "Lobsters",
        category: "developer",
        description: "Tech link aggregation (invite-only)",
    },
    "feed:dzone": {
        url: "https://dzone.com/feed",
        label: "DZone",
        category: "developer",
        description: "Developer tutorials & articles",
    },
    "feed:codrops": {
        url: "https://tympanus.net/codrops/feed/",
        label: "Codrops",
        category: "developer",
        description: "Web design & development tutorials",
    },
    "feed:smashing_mag": {
        url: "https://www.smashingmagazine.com/feed/",
        label: "Smashing Magazine",
        category: "developer",
        description: "Web dev, design, UX",
    },
    "feed:stack_overflow": {
        url: "https://stackoverflow.com/feeds",
        label: "Stack Overflow Blog",
        category: "developer",
        description: "Q&A community blog",
    },
    "feed:github_blog": {
        url: "https://github.blog/feed/",
        label: "GitHub Blog",
        category: "developer",
        description: "GitHub product updates & engineering",
    },
    "feed:github_trending": {
        url: "https://github.com/trending.atom",
        label: "GitHub Trending",
        category: "developer",
        description: "Trending repositories (Atom feed)",
    },
    "feed:hackerweb": {
        url: "https://hackerwebapp.com/rss",
        label: "Hacker Web",
        category: "developer",
        description: "HN stories in a clean web view",
    },
    // ── BUSINESS / SAAS / VC ─────────────────────────────────────────────────
    "feed:saastr": {
        url: "https://www.saastr.com/feed/",
        label: "SaaStr",
        category: "business",
        description: "B2B SaaS community & advice",
    },
    "feed:a16z": {
        url: "https://a16z.com/feed/",
        label: "a16z",
        category: "business",
        description: "Andreessen Horowitz insights",
    },
    "feed:ycombinator": {
        url: "https://www.ycombinator.com/news/.rss",
        label: "Y Combinator",
        category: "business",
        description: "YC news & startup resources",
    },
    "feed:producthunt": {
        url: "https://www.producthunt.com/feed",
        label: "Product Hunt",
        category: "business",
        description: "New products launched daily",
    },
    "feed:fastcompany": {
        url: "https://www.fastcompany.com/feed/rss",
        label: "Fast Company",
        category: "business",
        description: "Business, innovation, design",
    },
    "feed:forbes": {
        url: "https://www.forbes.com/real-time/feed2/",
        label: "Forbes",
        category: "business",
        description: "Business, tech, leadership",
    },
    "feed:inc": {
        url: "https://www.inc.com/rss/latest.rss",
        label: "Inc.com",
        category: "business",
        description: "Startups, leadership, growth",
    },
    "feed:first_round": {
        url: "https://firstround.com/feed/",
        label: "First Round Review",
        category: "business",
        description: "Startup advice & founder stories",
    },
    // ── FINANCE / CRYPTO ──────────────────────────────────────────────────────
    "feed:bloomberg": {
        url: "https://feeds.bloomberg.com/markets/news.rss",
        label: "Bloomberg Markets",
        category: "finance",
        description: "Markets, business, finance news",
    },
    "feed:reuters": {
        url: "https://feeds.reuters.com/reuters/technologyNews",
        label: "Reuters Tech",
        category: "finance",
        description: "Global tech & business news",
    },
    "feed:coindesk": {
        url: "https://www.coindesk.com/arc/outboundfeeds/rss/",
        label: "CoinDesk",
        category: "finance",
        description: "Bitcoin, crypto, blockchain news",
    },
    "feed:cointelegraph": {
        url: "https://cointelegraph.com/rss",
        label: "Cointelegraph",
        category: "finance",
        description: "Crypto & blockchain journalism",
    },
    "feed:financial_times": {
        url: "https://www.ft.com/rss/home",
        label: "Financial Times",
        category: "finance",
        description: "Global business & finance",
    },
    // ── GENERAL NEWS ───────────────────────────────────────────────────────────
    "feed:bbc_world": {
        url: "http://feeds.bbci.co.uk/news/world/rss.xml",
        label: "BBC World News",
        category: "general",
        description: "World news from BBC",
    },
    "feed:npr": {
        url: "https://feeds.npr.org/1001/rss.xml",
        label: "NPR News",
        category: "general",
        description: "National Public Radio top stories",
    },
    "feed:npr_tech": {
        url: "https://feeds.npr.org/1019/rss.xml",
        label: "NPR Technology",
        category: "general",
        description: "NPR tech & science coverage",
    },
    "feed:guardian": {
        url: "https://www.theguardian.com/world/rss",
        label: "The Guardian World",
        category: "general",
        description: "World news & analysis",
    },
    "feed:guardian_tech": {
        url: "https://www.theguardian.com/technology/rss",
        label: "The Guardian Tech",
        category: "general",
        description: "Technology news & opinion",
    },
    "feed:apnews": {
        url: "https://apnews.com/rss",
        label: "AP News",
        category: "general",
        description: "Associated Press top stories",
    },
    "feed:abc_news": {
        url: "https://abcnews.go.com/abcnews/topstories/rss",
        label: "ABC News",
        category: "general",
        description: "ABC News top headlines",
    },
    "feed:economist": {
        url: "https://www.economist.com/rss",
        label: "The Economist",
        category: "general",
        description: "Global affairs & business analysis",
    },
    "feed:theatlantic": {
        url: "https://www.theatlantic.com/feed/all/",
        label: "The Atlantic",
        category: "general",
        description: "Politics, culture, technology",
    },
    "feed:vox": {
        url: "https://www.vox.com/rss/index.xml",
        label: "Vox",
        category: "general",
        description: "Explainer journalism & current events",
    },
    "feed:quartz": {
        url: "https://qz.com/feed",
        label: "Quartz",
        category: "general",
        description: "Global business news & innovation",
    },
    "feed:dw_news": {
        url: "https://rss.dw.com/rdf/rss-en-all",
        label: "DW News",
        category: "general",
        description: "Deutsche Welle global news",
    },
    "feed:france24": {
        url: "https://www.france24.com/en/rss",
        label: "France 24",
        category: "general",
        description: "International news in English",
    },
    // ── SCIENCE & RESEARCH ────────────────────────────────────────────────────
    "feed:nature": {
        url: "https://www.nature.com/nature.rss",
        label: "Nature",
        category: "science",
        description: "Peer-reviewed science research",
    },
    "feed:science_daily": {
        url: "https://www.sciencedaily.com/rss/all.xml",
        label: "Science Daily",
        category: "science",
        description: "Latest science news & research",
    },
    "feed:phys_org": {
        url: "https://phys.org/rss-feed/",
        label: "Phys.org",
        category: "science",
        description: "Science & technology news",
    },
    "feed:new_scientist": {
        url: "https://www.newscientist.com/feed/home/",
        label: "New Scientist",
        category: "science",
        description: "Science news & features",
    },
    "feed:arxiv_cs_ai": {
        url: "https://rss.arxiv.org/rss/cs.AI",
        label: "ArXiv CS.AI (preprint)",
        category: "science",
        description: "AI machine learning preprints",
    },
    "feed:arxiv_cs_lg": {
        url: "https://rss.arxiv.org/rss/cs.LG",
        label: "ArXiv CS.LG (preprint)",
        category: "science",
        description: "Machine learning preprints",
    },
    "feed:mit_news_ai": {
        url: "https://news.mit.edu/rss/ai",
        label: "MIT News AI",
        category: "science",
        description: "MIT AI research & news",
    },
    "feed:nasa": {
        url: "https://www.nasa.gov/rss/dyn/breaking_news.rss",
        label: "NASA Breaking News",
        category: "science",
        description: "NASA missions, discoveries, launches",
    },
    "feed:ieee_spectrum": {
        url: "https://spectrum.ieee.org/feeds/feed.rss",
        label: "IEEE Spectrum",
        category: "science",
        description: "Engineering & technology",
    },
    "feed:quanta_magazine": {
        url: "https://www.quantamagazine.org/feed/",
        label: "Quanta Magazine",
        category: "science",
        description: "Mathematics & science journalism",
    },
    // ── SOCIAL / COMMUNITY ────────────────────────────────────────────────────
    // Note: Reddit RSS returns 403 from cloud IPs. Use the built-in "reddit" source
    // type instead — it uses the official JSON API and works everywhere.
    "feed:hn_best": {
        url: "https://hnrss.org/best",
        label: "Hacker News Best",
        category: "social",
        description: "HN top stories by score",
    },
    "feed:hn_newest": {
        url: "https://hnrss.org/newest",
        label: "Hacker News Newest",
        category: "social",
        description: "HN newest submissions",
    },
    "feed:hn_ask": {
        url: "https://hnrss.org/ask",
        label: "Hacker News Ask HN",
        category: "social",
        description: "HN ask community posts",
    },
    "feed:hn_show": {
        url: "https://hnrss.org/show",
        label: "Hacker News Show HN",
        category: "social",
        description: "HN show off posts",
    },
    // ── MARKETING / SALES ─────────────────────────────────────────────────────
    "feed:hubspot": {
        url: "https://blog.hubspot.com/marketing/feed",
        label: "HubSpot Marketing Blog",
        category: "marketing",
        description: "Inbound marketing & sales tips",
    },
    "feed:ahrefs": {
        url: "https://ahrefs.com/blog/feed/",
        label: "Ahrefs Blog",
        category: "marketing",
        description: "SEO & digital marketing",
    },
    "feed:moz": {
        url: "https://moz.com/blog/feed",
        label: "Moz Blog",
        category: "marketing",
        description: "SEO insights & tools",
    },
    "feed:search_engine_land": {
        url: "https://searchengineland.com/feed",
        label: "Search Engine Land",
        category: "marketing",
        description: "Digital marketing & SEO news",
    },
    "feed:adweek": {
        url: "https://www.adweek.com/feed/",
        label: "Adweek",
        category: "marketing",
        description: "Advertising & marketing industry",
    },
    // ── CYBERSECURITY ─────────────────────────────────────────────────────────
    "feed:krebsonsecurity": {
        url: "https://krebsonsecurity.com/feed/",
        label: "Krebs on Security",
        category: "security",
        description: "Cybersecurity investigation & news",
    },
    "feed:hacker_news_security": {
        url: "https://feeds.feedburner.com/TheHackersNews",
        label: "The Hacker News",
        category: "security",
        description: "Cybersecurity news & vulnerabilities",
    },
    "feed:darkreading": {
        url: "https://www.darkreading.com/rss.xml",
        label: "Dark Reading",
        category: "security",
        description: "Cybersecurity strategies & news",
    },
    "feed:bleepingcomputer": {
        url: "https://www.bleepingcomputer.com/feed/",
        label: "Bleeping Computer",
        category: "security",
        description: "Tech news & security how-tos",
    },
    "feed:schneier": {
        url: "https://www.schneier.com/feed/atom/",
        label: "Schneier on Security",
        category: "security",
        description: "Security & cryptography blog",
    },
    // ── TECH COMPANY ENGINEERING BLOGS ────────────────────────────────────────
    "feed:netflix_techblog": {
        url: "https://netflixtechblog.com/feed",
        label: "Netflix Tech Blog",
        category: "engineering",
        description: "Netflix engineering & architecture",
    },
    "feed:stripe_blog": {
        url: "https://stripe.com/blog/feed",
        label: "Stripe Blog",
        category: "engineering",
        description: "Payments & fintech engineering",
    },
    "feed:spotify_engineering": {
        url: "https://engineering.atspotify.com/feed/",
        label: "Spotify Engineering",
        category: "engineering",
        description: "Spotify tech & infrastructure",
    },
    "feed:airbnb_eng": {
        url: "https://medium.com/feed/airbnb-engineering",
        label: "Airbnb Engineering",
        category: "engineering",
        description: "Airbnb tech & product",
    },
    "feed:uber_eng": {
        url: "https://eng.uber.com/feed/",
        label: "Uber Engineering",
        category: "engineering",
        description: "Uber tech & infrastructure",
    },
    "feed:cloudflare_blog": {
        url: "https://blog.cloudflare.com/rss/",
        label: "Cloudflare Blog",
        category: "engineering",
        description: "Web performance & security",
    },
    "feed:aws_news": {
        url: "https://aws.amazon.com/blogs/aws/feed/",
        label: "AWS News Blog",
        category: "engineering",
        description: "Amazon Web Services updates",
    },
    // ── SECURITY FEEDS (SPECIFIC) ─────────────────────────────────────────────
    "feed:riskybiz": {
        url: "https://riskybiznews.github.io/risky-biz-news/feed.xml",
        label: "Risky Business News",
        category: "security",
        description: "Cybersecurity podcast & news",
    },
    "feed:cisa": {
        url: "https://www.cisa.gov/uscert/ncas/alerts.xml",
        label: "CISA Alerts (US-CERT)",
        category: "security",
        description: "Official US cyber advisories",
    },
    // ── ENTERTAINMENT / CULTURE ────────────────────────────────────────────────
    "feed:vice": {
        url: "https://www.vice.com/en_us/rss",
        label: "Vice",
        category: "culture",
        description: "Culture, tech, politics",
    },
    "feed:buzzfeed": {
        url: "https://www.buzzfeed.com/feed.xml",
        label: "BuzzFeed",
        category: "culture",
        description: "Trending culture & tech",
    },
    // ── OPEN SOURCE / DEVOPS ─────────────────────────────────────────────────
    "feed:kubernetes": {
        url: "https://kubernetes.io/feed.xml",
        label: "Kubernetes Blog",
        category: "devops",
        description: "K8s releases & community news",
    },
    "feed:digitalocean": {
        url: "https://www.digitalocean.com/community/tutorials/the-loop/feed",
        label: "DigitalOcean Community",
        category: "devops",
        description: "Tutorials & cloud how-tos",
    },
    "feed:redhat": {
        url: "https://www.redhat.com/en/rss/blog",
        label: "Red Hat Blog",
        category: "devops",
        description: "Enterprise open source & Linux",
    },
    // ── INTERNATIONAL ────────────────────────────────────────────────────────
    "feed:techinasia": {
        url: "https://www.techinasia.com/feed",
        label: "Tech in Asia",
        category: "international",
        description: "Asia tech & startup news",
    },
    "feed:sifted": {
        url: "https://sifted.eu/feed/",
        label: "Sifted (EU/UK)",
        category: "international",
        description: "European startup ecosystem",
    },
    "feed:tech_eu": {
        url: "https://tech.eu/feed/",
        label: "Tech.eu",
        category: "international",
        description: "European tech news",
    },
    "feed:eu_startups": {
        url: "https://www.eu-startups.com/feed/",
        label: "EU-Startups",
        category: "international",
        description: "European early-stage startups",
    },
    // ── LINK AGGREGATORS ──────────────────────────────────────────────────────
    "feed:pocket": {
        url: "https://getpocket.com/explore/popular/rss",
        label: "Pocket Popular",
        category: "aggregator",
        description: "Articles saved & recommended",
    },
    "feed:digg": {
        url: "https://digg.com/rss/top.rss",
        label: "Digg",
        category: "aggregator",
        description: "Best of the web",
    },
    "feed:designer_news": {
        url: "https://www.designernews.co/rss",
        label: "Designer News",
        category: "aggregator",
        description: "Design & UX community links",
    },
    "feed:sidebar": {
        url: "https://sidebar.io/feed",
        label: "Sidebar.io",
        category: "aggregator",
        description: "Best design links daily",
    },
    "feed:hacker_newsletter": {
        url: "https://www.hackernewsletter.com/feed",
        label: "Hacker Newsletter",
        category: "aggregator",
        description: "Weekly HN curated picks",
    },
};
/** All unique categories used in the catalog */
export const FEED_CATEGORIES = [...new Set(Object.values(FEED_CATALOG).map(f => f.category))].sort();
/** Lookup a feed by its source_type key */
export function getFeedUrl(sourceType) {
    const entry = FEED_CATALOG[sourceType];
    return entry?.url ?? null;
}
/** Check if a source type is a built-in feed (vs a built-in source type like hacker_news) */
export function isBuiltInFeed(sourceType) {
    return sourceType in FEED_CATALOG;
}
