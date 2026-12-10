/**
 * The keyword check: a free, instant and explainable comparison of a job description with the person's resume and LinkedIn profile. It runs before
 * any AI (and without credits). Pure: no database, no model, no clock.
 *
 * 1. Terms are found in the job description: a list of common skills and tools (with their usual spellings), plus words the posting itself treats as
 *    terms (acronyms and capitalised product names that appear more than once or in a requirements line).
 * 2. A term counts as "required" when it sits in a line that says must, required, requirements, you have, qualifications or "x+ years".
 * 3. Each term is looked for in the person's text with the same spellings. Score = weighted share of terms found (required terms count double),
 *    0..100, with the title words as a small extra signal. The answer lists what matched and what is missing, so it never needs trusting blindly.
 */

/** Canonical term -> other spellings. Lower case; matched on word boundaries. */
const SYNONYMS: Record<string, string[]> = {
    javascript: ["js", "ecmascript"], typescript: ["ts"], "node.js": ["nodejs", "node js", "node"], react: ["react.js", "reactjs"], "vue.js": ["vue", "vuejs"],
    angular: ["angularjs"], "next.js": ["nextjs"], python: [], java: [], "c#": ["csharp", ".net", "dotnet"], "c++": ["cpp"], go: ["golang"], rust: [], ruby: ["rails", "ruby on rails"],
    php: ["laravel"], kotlin: [], swift: ["ios"], android: [], sql: ["mysql", "postgresql", "postgres", "mariadb", "sql server"], nosql: ["mongodb", "dynamodb", "cassandra"],
    graphql: [], "rest api": ["rest apis", "restful", "rest"], microservices: ["micro-services"], kubernetes: ["k8s"], docker: ["containers"], terraform: [],
    aws: ["amazon web services"], gcp: ["google cloud"], azure: [], "ci/cd": ["ci cd", "continuous integration", "continuous delivery"], linux: [], git: ["github", "gitlab"],
    "machine learning": ["ml"], "deep learning": [], llm: ["llms", "large language models", "genai", "generative ai"], nlp: ["natural language processing"],
    pytorch: [], tensorflow: [], pandas: [], spark: ["pyspark", "apache spark"], airflow: [], dbt: [], snowflake: [], databricks: [], tableau: [], "power bi": ["powerbi"],
    looker: [], excel: ["spreadsheets", "google sheets"], statistics: ["statistical"], "a/b testing": ["ab testing", "experimentation", "experiments"], analytics: ["analytical"],
    figma: [], sketch: [], "user research": ["ux research"], "design systems": ["design system"], prototyping: ["prototypes"], "ux design": ["ux", "user experience"], "ui design": ["ui", "user interface"],
    "product management": ["product manager", "product owner"], roadmap: ["roadmaps", "roadmapping"], agile: ["scrum", "kanban"], jira: [], "stakeholder management": ["stakeholders"],
    "go-to-market": ["gtm", "go to market"], b2b: [], saas: [], "enterprise sales": ["enterprise"], salesforce: ["sfdc"], hubspot: [], crm: [], "account management": ["account manager"],
    "business development": ["bizdev"], "lead generation": ["lead gen", "prospecting", "outbound"], negotiation: ["negotiating"], "cold calling": [], quota: ["quotas"],
    seo: ["search engine optimization"], sem: ["ppc", "paid search", "google ads"], "content marketing": ["content strategy"], "email marketing": [], "social media": [],
    "performance marketing": ["paid acquisition", "paid social"], copywriting: ["copywriter"], branding: ["brand"], "marketing automation": ["marketo", "pardot"],
    "customer success": ["customer experience"], onboarding: [], "project management": ["project manager", "pmp"], "people management": ["managing a team", "team lead", "line management", "direct reports"],
    leadership: ["lead a team", "leading teams"], mentoring: ["mentor", "coaching"], communication: ["communicator", "written and verbal"], "cross-functional": ["cross functional"],
    budgeting: ["budget", "budgets"], "financial modeling": ["financial modelling"], accounting: ["gaap", "ifrs"], "fp&a": ["financial planning"], "risk management": [],
    compliance: ["regulatory"], recruiting: ["recruitment", "talent acquisition", "sourcing"], hris: ["workday"], "supply chain": ["logistics", "procurement"], operations: [],
    security: ["cybersecurity", "infosec"], "data engineering": ["data pipelines", "etl"], "data science": ["data scientist"], "data analysis": ["data analyst"],
    testing: ["qa", "unit tests", "test automation", "cypress", "playwright", "jest"], "system design": ["architecture", "distributed systems"], "mobile development": ["mobile apps", "react native", "flutter"],
};

const STOP = new Set([
    "the", "and", "for", "with", "you", "our", "are", "will", "your", "this", "that", "from", "have", "has", "who", "what", "about", "into", "they", "them", "their", "role", "team",
    "we", "us", "a", "an", "of", "to", "in", "on", "at", "or", "as", "is", "be", "by", "it", "if", "all", "can", "job", "work", "company", "experience", "years", "year", "new",
    "linkedin", "apply", "benefits", "salary", "remote", "hybrid", "office", "location", "please", "equal", "opportunity", "employer", "inc", "ltd", "llc", "gmbh", "plus",
    "ceo", "cto", "vp", "hr", "usa", "uk", "eu", "us", "eod", "eg", "ie", "etc", "faq", "pto", "ote", "nda", "fte", "tbd", "asap", "tl;dr", "ai",
]);

const REQUIRED_LINE = /\b(must|required|requirements?|you have|you bring|qualifications?|what we.?re looking for|\d+\s*\+?\s*years?)\b/i;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
/** A word-boundary pattern that also works for terms with symbols (c#, c++, node.js, ci/cd). */
const termPattern = (t: string) => new RegExp(`(^|[^a-z0-9+#])${escape(t)}(?=$|[^a-z0-9+#])`, "i");

const CANON = Object.entries(SYNONYMS).map(([canon, alts]) => ({ canon, patterns: [canon, ...alts].map(termPattern) }));

export interface KeywordCheck {
    score: number;
    matched: string[];
    missing: string[];
    required_missing: string[];
    terms_checked: number;
    years_asked: number | null;
    title_overlap: number;
    /** short plain sentences a person can act on */
    notes: string[];
    /** false when there was not enough text to compare (no description or no resume/profile) */
    usable: boolean;
}

function has(text: string, patterns: RegExp[]): boolean {
    return patterns.some((p) => p.test(text));
}

/** Terms the posting itself uses as names: acronyms (KPI, OKRs) and inner-capital tool names (HubSpot, PagerDuty) seen twice or in a requirements line. */
function postingTerms(description: string): Map<string, boolean> {
    const out = new Map<string, boolean>();
    const counts = new Map<string, number>();
    const inRequired = new Set<string>();
    for (const line of description.split(/\n|(?<=[.;])\s+/)) {
        const required = REQUIRED_LINE.test(line);
        for (const m of line.matchAll(/\b([A-Z][a-z]+[A-Z][A-Za-z]+|[A-Z]{2,6}s?|[A-Z][a-z]{2,}(?:\.(?:js|io|ai))?)\b/g)) {
            const raw = m[1];
            const word = raw.toLowerCase();
            // sentence starts and common words are not terms
            if (STOP.has(word) || STOP.has(word.replace(/s$/, "")) || word.length < 2) continue;
            // a plain capitalised word ("Strong", "Berlin", the company's own name) is not taken as a term: too many false alarms
            if (/^[A-Z][a-z]{2,}$/.test(raw)) continue;
            if (CANON.some((c) => has(word, c.patterns))) continue;
            counts.set(word, (counts.get(word) ?? 0) + 1);
            if (required) inRequired.add(word);
        }
    }
    for (const [w, n] of counts) if (n >= 2 || inRequired.has(w)) out.set(w, inRequired.has(w));
    return out;
}

const TITLE_STOP = new Set(["senior", "sr", "junior", "jr", "lead", "head", "of", "and", "the", "i", "ii", "iii", "iv", "staff", "principal", "associate", "manager", "mid", "level", "remote", "hybrid", "f", "m", "d", "w", "x"]);
const titleWords = (t: string) => t.toLowerCase().split(/[^a-z0-9+#]+/).filter((w) => w.length > 1 && !TITLE_STOP.has(w));

export function keywordCheck(input: { description: string | null | undefined; title?: string | null; resume: string | null | undefined }): KeywordCheck {
    const description = String(input.description ?? "").slice(0, 30000);
    const resume = String(input.resume ?? "").slice(0, 60000);
    const empty: KeywordCheck = { score: 0, matched: [], missing: [], required_missing: [], terms_checked: 0, years_asked: null, title_overlap: 0, notes: [], usable: false };
    if (description.trim().length < 80) return { ...empty, notes: ["There is no job description yet, so there is nothing to compare."] };
    if (resume.trim().length < 80) return { ...empty, notes: ["Add your resume text or read your LinkedIn profile in Career profile first, so there is something to compare."] };

    const lines = description.split(/\n|(?<=[.;])\s+/);
    const requiredText = lines.filter((l) => REQUIRED_LINE.test(l)).join("\n");
    const terms: { term: string; required: boolean; found: boolean }[] = [];
    for (const { canon, patterns } of CANON) {
        if (!has(description, patterns)) continue;
        terms.push({ term: canon, required: has(requiredText, patterns), found: has(resume, patterns) });
    }
    const known = new Set(terms.map((t) => t.term));
    for (const [word, required] of postingTerms(description)) {
        if (known.has(word)) continue;
        known.add(word);
        terms.push({ term: word, required, found: termPattern(word).test(resume) });
    }

    const years = [...description.matchAll(/(\d{1,2})\s*\+?\s*(?:-\s*\d{1,2}\s*)?years?/gi)].map((m) => Number(m[1])).filter((n) => n > 0 && n < 31);
    const yearsAsked = years.length ? Math.min(...years) : null;

    const tw = titleWords(String(input.title ?? ""));
    const rw = new Set(titleWords(resume.slice(0, 20000)));
    const titleOverlap = tw.length ? Math.round((tw.filter((w) => rw.has(w)).length / tw.length) * 100) : 0;

    const weight = (t: { required: boolean }) => (t.required ? 2 : 1);
    const total = terms.reduce((s, t) => s + weight(t), 0);
    const got = terms.filter((t) => t.found).reduce((s, t) => s + weight(t), 0);
    const termScore = total ? got / total : 0;
    const score = terms.length ? Math.round(Math.min(1, termScore * 0.85 + (titleOverlap / 100) * 0.15) * 100) : Math.round((titleOverlap / 100) * 50);

    const matched = terms.filter((t) => t.found).map((t) => t.term);
    const missing = terms.filter((t) => !t.found).sort((a, b) => Number(b.required) - Number(a.required)).map((t) => t.term);
    const requiredMissing = terms.filter((t) => !t.found && t.required).map((t) => t.term);

    const notes: string[] = [];
    if (!terms.length) notes.push("The posting names few specific skills, so the score leans on the job title.");
    if (requiredMissing.length) notes.push(`The posting asks for ${requiredMissing.slice(0, 4).join(", ")}. If you have it, say so in your resume in those words.`);
    else if (missing.length) notes.push(`Worth adding if true: ${missing.slice(0, 4).join(", ")}.`);
    if (yearsAsked) notes.push(`It asks for about ${yearsAsked}+ years of experience. Make your years easy to see.`);
    if (tw.length && titleOverlap < 50) notes.push("Your resume does not use the words of this job title. If the work matches, use the title's words in your summary.");
    if (score >= 75) notes.push("Strong keyword match.");

    return { score, matched: matched.slice(0, 40), missing: missing.slice(0, 40), required_missing: requiredMissing.slice(0, 20), terms_checked: terms.length, years_asked: yearsAsked, title_overlap: titleOverlap, notes, usable: true };
}
