// Stub Appwrite cloud-function invoker for sitev2.
// sitev2 calls its own Fastify API directly via lib/api/* clients, so the
// legacy Appwrite function invoker is unused. LexicalMessageEditor.jsx
// imports a few names from here — stub them so the build resolves.
export const generateGroqResponse = async (..._args: unknown[]) => {
  return { generatedText: "" };
};

// Other functions agency-site exposed; here only for build-time resolution.
export const deleteCampaignWithLeads = async (..._args: unknown[]) => null;
export const deleteLeadSheetWithLeads = async (..._args: unknown[]) => null;
export const deleteSelectedLeads = async (..._args: unknown[]) => null;
export const getScheduledPosts = async (..._args: unknown[]) => [];
export const searchLeadsForLeadSheet = async (..._args: unknown[]) => null;
export const resetImportStatus = async (..._args: unknown[]) => null;
export const initializeDefaultWorkspace = async (..._args: unknown[]) => null;
export const getGroupMembers = async (..._args: unknown[]) => [];
export const autoImportGroupMembers = async (..._args: unknown[]) => null;
