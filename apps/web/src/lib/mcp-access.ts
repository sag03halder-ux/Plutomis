/**
 * What an AI assistant connected through the Plutomis MCP may do, in plain language (docs/mcp-oauth.md, "Scopes").
 * `plutomis:write` implies reading; a connection with neither scope cannot use any Plutomis data. The API describes the scopes itself
 * (consent-info `permissions`); the texts here are the fallback for an older API and the labels of the Connected AI assistants card.
 */
export type McpAccess = "write" | "read" | "none";

export function mcpAccessOf(scopes: readonly string[]): McpAccess {
  if (scopes.includes("plutomis:write")) return "write";
  return scopes.includes("plutomis:read") ? "read" : "none";
}

export const MCP_ACCESS_LABEL: Record<McpAccess, string> = {
  write: "Can read and make changes",
  read: "Can read",
  none: "Cannot read or change anything",
};

export const MCP_PERMISSION_TEXT = {
  read: "See your campaigns, leads, inbox, analytics, docs, meeting notes and CRM",
  write: "Act for you when you confirm in the chat: reply to messages and emails, publish posts, edit docs, update campaigns, tasks and the CRM",
  identity: "Your name and email",
  offline: "Stay connected until you disconnect it",
} as const;

/** The lines to list on the consent page for the requested scopes. */
export function mcpPermissionLines(scopes: readonly string[]): string[] {
  const access = mcpAccessOf(scopes);
  const lines: string[] = [];
  if (access !== "none") lines.push(MCP_PERMISSION_TEXT.read);
  if (access === "write") lines.push(MCP_PERMISSION_TEXT.write);
  if (scopes.includes("profile") || scopes.includes("email")) lines.push(MCP_PERMISSION_TEXT.identity);
  if (scopes.includes("offline_access")) lines.push(MCP_PERMISSION_TEXT.offline);
  return lines;
}
