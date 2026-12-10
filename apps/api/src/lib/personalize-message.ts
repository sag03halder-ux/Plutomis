import { generateGroqResponse } from "../services/generate-groq-response.service.js";
import { normaliseVariables } from "./normalise-variables.js";
import { DeckLinkUnavailableError, usesDeckLink } from "./deck-link.js";
/**
 * V1-compatible personalizer. Async to allow AI tag processing.
 *
 * Performance note: each unique AI tag triggers one Groq API call (~500ms-2s).
 * Messages with N AI tags take N * latency. For high-volume paths, consider
 * pre-resolving AI variations during cron scheduling.
 *
 * {{deck_link}} (or {deck_link}): filled from `deckLink`, a function the sender passes (it makes or reuses the lead's share link). It is never blanked:
 * with no deck or no link the function throws DeckLinkUnavailableError, and a text that uses the variable with no function given throws too, so a
 * message with the raw token in it is never returned. The sender holds the message on that error.
 */
export async function personalizeMessage(options) {
    let { template, lead = {}, account = {}, log, skipAi = false, deckLink } = options;
    if (!template)
        return "";
    // every spelling of a variable that the editor or an AI can produce ({{ first_name }}, {firstName}, {{Lead Location}}...) is filled in;
    // a name nobody knows is left as written
    template = normaliseVariables(template);
    let deckUrl = "";
    if (usesDeckLink(template)) {
        if (typeof deckLink !== "function")
            throw new DeckLinkUnavailableError("no_resolver", "This message uses {{deck_link}} but no deck link was provided for it.");
        deckUrl = String((await deckLink()) ?? "").trim();
        if (!deckUrl)
            throw new DeckLinkUnavailableError("link_failed");
    }
    const leadSafe = lead || {};
    const leadFirstName = leadSafe.firstName || leadSafe.fullName?.split(" ")[0] || leadSafe.name?.split(" ")[0] || "";
    const leadLastName = leadSafe.lastName ||
        (leadSafe.fullName && leadSafe.fullName.split(" ").length > 1
            ? leadSafe.fullName.split(" ").slice(1).join(" ")
            : leadSafe.name && leadSafe.name.split(" ").length > 1
                ? leadSafe.name.split(" ").slice(1).join(" ")
                : "");
    const leadFullName = leadSafe.fullName || leadSafe.name || "";
    const leadCompany = leadSafe.currentCompany || leadSafe.company || "";
    const leadOccupation = leadSafe.occupation || leadSafe.headline || "";
    const leadLocation = leadSafe.location || "";
    const leadHeadline = leadSafe.headline || "";
    const leadTimeAtCompany = leadSafe.timeAtCurrentCompany || "";
    const leadJobTitle = leadSafe.occupation || leadSafe.role || "";
    const accountSafe = account || {};
    const senderFirstName = accountSafe.firstName || accountSafe.name?.split(" ")[0] || accountSafe.accountName?.split(" ")[0] || "";
    const senderLastName = accountSafe.lastName ||
        (accountSafe.name && accountSafe.name.split(" ").length > 1
            ? accountSafe.name.split(" ").slice(1).join(" ")
            : accountSafe.accountName && accountSafe.accountName.split(" ").length > 1
                ? accountSafe.accountName.split(" ").slice(1).join(" ")
                : "");
    const senderFullName = accountSafe.name || accountSafe.accountName || "";
    const senderOccupation = accountSafe.occupation || "";
    const senderCurrentCompany = accountSafe.currentCompany || "";
    const senderTimeAtCompany = accountSafe.timeAtCurrentCompany || "";
    const senderLocation = accountSafe.location || "";
    const replacements = {
        // the share link of the deck: asked for only when the text uses it, never an empty string (see above)
        "{{deck_link}}": deckUrl,
        "{deck_link}": deckUrl,
        // IMPORTANT: double-brace patterns must be listed BEFORE single-brace ones
        // so the {{first_name}} pattern matches and replaces BEFORE the {first_name}
        // pattern has a chance to match the leftover single braces. (V1 had this same
        // ordering bug; only fixing it for V2 because users hit it.)
        "{{first_name}}": leadFirstName,
        "{{last_name}}": leadLastName,
        "{{full_name}}": leadFullName,
        "{{name}}": leadFullName,
        "{{company}}": leadCompany,
        "{{occupation}}": leadOccupation,
        "{{location}}": leadLocation,
        "{{headline}}": leadHeadline,
        "{{Lead First Name}}": leadFirstName,
        "{{Lead Last Name}}": leadLastName,
        "{{Lead Full Name}}": leadFullName,
        "{{Lead Company Name}}": leadCompany,
        "{{Lead Current Company Name}}": leadCompany,
        "{{Lead Time at Company}}": leadTimeAtCompany,
        "{{Lead Job Title}}": leadJobTitle,
        "{{Lead Headline}}": leadHeadline,
        "{{Lead First name}}": leadFirstName,
        "{{lead first name}}": leadFirstName,
        "{{Lead Name}}": leadFullName,
        "{{lead name}}": leadFullName,
        "{{Lead Company}}": leadCompany,
        "{{lead company}}": leadCompany,
        "{{Sender First Name}}": senderFirstName,
        "{{Sender Last Name}}": senderLastName,
        "{{Sender Full Name}}": senderFullName,
        "{{Sender Occupation}}": senderOccupation,
        "{{Sender Current Company}}": senderCurrentCompany,
        "{{Sender Time at Company}}": senderTimeAtCompany,
        "{{Sender Location}}": senderLocation,
        // Single-brace patterns (less common; listed last to avoid the bug above)
        "{first_name}": leadFirstName,
        "{last_name}": leadLastName,
        "{full_name}": leadFullName,
        "{name}": leadFullName,
        "{company}": leadCompany,
        "{occupation}": leadOccupation,
        "{location}": leadLocation,
        "{headline}": leadHeadline,
    };
    let personalized = template;
    let blanked = false;
    for (const [pattern, replacement] of Object.entries(replacements)) {
        const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(escaped, "gi");
        if (!replacement && re.test(personalized)) blanked = true;
        personalized = personalized.replace(re, replacement);
    }
    // A variable that had no value ("Hi {{first_name}}, ...") leaves "Hi , ...": close the gap it left before a comma or a full stop, and a double space.
    if (blanked) personalized = personalized.replace(/[ \t]+([,.!?;:])/g, "$1").replace(/(\S)[ \t]{2,}(?=\S)/g, "$1 ");
    // Process AI variation tags — V1 parity
    // Patterns: {{AI:label:prompt}} or {{AI:prompt}}
    // The label is just a readability marker for the template author; we don't
    // cache by it (matches V1). The prompt is what gets sent to Groq.
    if (!skipAi) {
        const aiPattern = /\{\{AI:[^}]+\}\}/g;
        const matches = personalized.match(aiPattern);
        if (matches && matches.length > 0) {
            log?.info?.({ count: matches.length }, `[PERSONALIZE] Found ${matches.length} AI variation tag(s)`);
            for (const match of matches) {
                let prompt = "";
                // Try {{AI:label:prompt}} first (label is anything up to first colon, prompt is the rest)
                const dualMatch = match.match(/\{\{AI:[^:]+:([\s\S]*?)\}\}/);
                if (dualMatch) {
                    prompt = dualMatch[1]?.trim() ?? "";
                }
                else {
                    // Fall back to {{AI:prompt}}
                    const singleMatch = match.match(/\{\{AI:([\s\S]*?)\}\}/);
                    if (singleMatch) {
                        prompt = singleMatch[1]?.trim() ?? "";
                    }
                }
                if (!prompt) {
                    log?.warn?.({ tag: match }, "[PERSONALIZE] Skipping malformed/empty AI tag");
                    personalized = personalized.replace(match, "");
                    continue;
                }
                try {
                    const aiResult = await generateGroqResponse({ prompt }, log);
                    if (aiResult.generatedText && aiResult.generatedText.trim()) {
                        personalized = personalized.replace(match, aiResult.generatedText);
                        log?.info?.({ tagLength: match.length, aiLength: aiResult.generatedText.length }, "[PERSONALIZE] AI variation resolved");
                    }
                    else {
                        // Drop the tag. It used to be replaced with the author's PROMPT, so the prospect received
                        // an instruction such as "Write one friendly sentence about their company" mid-message.
                        log?.warn?.({ prompt }, "[PERSONALIZE] AI returned empty, dropping the tag");
                        personalized = personalized.replace(match, "");
                    }
                }
                catch (aiError) {
                    log?.error?.({ err: aiError.message, tag: match }, "[PERSONALIZE] AI variation failed, dropping the tag");
                    personalized = personalized.replace(match, "");
                }
            }
        }
    }
    return personalized;
}
