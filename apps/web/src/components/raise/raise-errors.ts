import { ApiError } from "@/lib/api/http";

/** The funding suite is off for this workspace (or the API is older than this page): the server answers 403 or 404. Kept apart from the hooks so the
 * editors that only ask "is there a deck" do not load the Raise hooks. */
export const isUnavailable = (e: unknown) => e instanceof ApiError && (e.status === 403 || e.status === 404);
