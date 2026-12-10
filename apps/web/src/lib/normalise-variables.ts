/**
 * normaliseVariables(text): turns every spelling of a message variable that AI writes (or a person pastes) into the one form the editor draws as a
 * pill and the sender fills in. {{ first_name }}, {firstName}, {{First Name}}, {{FIRST_NAME}}, {{{first_name}}}, {{lead_first_name}} and
 * {{your_name}} all become a spelling in the list below; anything it does not know is left exactly as written, so the Message Library checks still
 * refuse it and the preview shows it as an unknown variable. Pure, idempotent and tested.
 *
 * This is a COPY of appwrite-functions/api-server/src/lib/normalise-variables.ts (the server runs it on every AI path that writes message text and at
 * send time). Keep the two identical: both test files run the same case table (api-server src/tests/fixtures/normalise-variables-cases.json), and
 * the web test also compares the two files.
 *
 * Never touched: {{AI:label:prompt}} tags (and the text inside them), square-bracket placeholders such as [first_name], code or JSON in braces,
 * and any name that is not in the table.
 */

/** The spellings the editor and the sender both know. Everything the table below resolves to is one of these. */
const SENDER_FIRST = "{{Sender First Name}}", SENDER_LAST = "{{Sender Last Name}}", SENDER_FULL = "{{Sender Full Name}}", SENDER_JOB = "{{Sender Occupation}}", SENDER_COMPANY = "{{Sender Current Company}}", SENDER_LOCATION = "{{Sender Location}}", SENDER_TIME = "{{Sender Time at Company}}";

/** Letters and digits only, lower case: "firstName", "First Name", "first-name" and "first_name" all read "firstname". */
const ALIASES: Record<string, string> = {
    // the short names the Message Library picker offers
    firstname: "{{first_name}}", first: "{{first_name}}", fname: "{{first_name}}", givenname: "{{first_name}}", forename: "{{first_name}}",
    lastname: "{{last_name}}", last: "{{last_name}}", lname: "{{last_name}}", surname: "{{last_name}}", familyname: "{{last_name}}",
    fullname: "{{full_name}}",
    name: "{{name}}",
    company: "{{company}}", companyname: "{{company}}", currentcompany: "{{company}}", currentcompanyname: "{{company}}", organization: "{{company}}", organisation: "{{company}}", employer: "{{company}}",
    headline: "{{headline}}", occupation: "{{occupation}}", location: "{{location}}",
    jobtitle: "{{Lead Job Title}}", title: "{{Lead Job Title}}", role: "{{Lead Job Title}}", position: "{{Lead Job Title}}",
    timeatcompany: "{{Lead Time at Company}}",
    // the older spellings with "Lead" the toolbar of the editor inserts (all of them are filled in at send time)
    leadfirstname: "{{Lead First Name}}", leadlastname: "{{Lead Last Name}}", leadfullname: "{{Lead Full Name}}", leadname: "{{Lead Name}}",
    leadcompanyname: "{{Lead Company Name}}", leadcurrentcompanyname: "{{Lead Current Company Name}}", leadcompany: "{{Lead Company}}",
    leadtimeatcompany: "{{Lead Time at Company}}", leadjobtitle: "{{Lead Job Title}}", leadheadline: "{{Lead Headline}}",
    // "Lead Location" is not filled in by the sender (the editor's toolbar offers it anyway); {{location}} is
    leadlocation: "{{location}}", leadoccupation: "{{occupation}}",
    // the sender
    senderfirstname: SENDER_FIRST, yourfirstname: SENDER_FIRST, myfirstname: SENDER_FIRST,
    senderlastname: SENDER_LAST, yourlastname: SENDER_LAST, mylastname: SENDER_LAST,
    senderfullname: SENDER_FULL, sendername: SENDER_FULL, yourname: SENDER_FULL, myname: SENDER_FULL, yourfullname: SENDER_FULL,
    senderoccupation: SENDER_JOB, sendertitle: SENDER_JOB, senderjobtitle: SENDER_JOB, senderrole: SENDER_JOB, yourtitle: SENDER_JOB, yourjobtitle: SENDER_JOB, yourrole: SENDER_JOB,
    sendercurrentcompany: SENDER_COMPANY, sendercompany: SENDER_COMPANY, sendercompanyname: SENDER_COMPANY, yourcompany: SENDER_COMPANY, mycompany: SENDER_COMPANY,
    senderlocation: SENDER_LOCATION, yourlocation: SENDER_LOCATION,
    sendertimeatcompany: SENDER_TIME,
    // the share link of the Raise pitch deck, filled at send time (one link per lead)
    decklink: "{{deck_link}}", pitchdeck: "{{deck_link}}", pitchdecklink: "{{deck_link}}", deckurl: "{{deck_link}}", decklinkurl: "{{deck_link}}",
};

/** What a name between braces may look like: a word, then words joined by space, underscore, hyphen or dot. Anything else (quotes, colons, digits first) is not a variable. */
const NAME_RE = /^[A-Za-z][A-Za-z0-9 _.\-]*$/;
const keyOf = (inner: string) => inner.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/[^a-z0-9]/g, "");

/** The spelling for the name written between the braces, or null when it is not a variable this app knows. */
export function canonicalVariable(inner: string): string | null {
    const name = inner.trim();
    if (!name || name.length > 60 || !NAME_RE.test(name)) return null;
    return ALIASES[keyOf(name)] ?? null;
}

const AI_TAG_RE = /(\{\{\s*AI\s*:[^}]*\}\})/gi;
/** 1 to 4 braces, a name (no braces, no line break), 1 to 4 braces: {x}, {{x}}, {{{x}}}, {{x} and {x}} are all read as "the variable x". */
const VAR_RE = /\{{1,4}\s*([^{}\n]{1,80}?)\s*\}{1,4}/g;
/** {{ {{first_name}} }}: a variable that is wrapped in another pair of braces. */
const WRAPPED_RE = /\{{1,3}\s*(\{\{[^{}\n]{1,80}\}\})\s*\}{1,3}/g;

function rewrite(part: string): string {
    if (!part.includes("{")) return part;
    let out = part.replace(VAR_RE, (whole, inner: string) => canonicalVariable(inner) ?? whole);
    for (let i = 0; i < 3 && WRAPPED_RE.test(out); i++) out = out.replace(WRAPPED_RE, (whole, token: string) => (canonicalVariable(token.slice(2, -2)) ? token : whole));
    return out;
}

export function normaliseVariables(text: string): string {
    if (typeof text !== "string" || !text.includes("{")) return text;
    return text.split(AI_TAG_RE).map((part, i) => (i % 2 === 1 ? part : rewrite(part))).join("");
}
