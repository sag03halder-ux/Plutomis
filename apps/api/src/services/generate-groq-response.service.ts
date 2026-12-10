import { generateGroqResponseText } from "./ai/groq.js";
export async function generateGroqResponse(input, log) {
    return generateGroqResponseText(input, log);
}
