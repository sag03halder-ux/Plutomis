import { fetchLinkedInProfile } from "../lib/unipile.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
export async function checkConnection(params, log) {
    let profile;
    try {
        // Resolve the caller's account_id (DB UUID or Unipile id string) before
        // delegating to Unipile.
        const { unipileAccountId } = await resolveUnipileAccountId(params.account_id);
        profile = await fetchLinkedInProfile(params.profile_id, unipileAccountId);
        console.log({ profile });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error("Error fetching profile:", message);
        throw error;
    }
    return { profile };
}
