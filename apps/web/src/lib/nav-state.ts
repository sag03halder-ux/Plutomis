/**
 * Which sidebar groups are open. The user's choice per group is kept in this browser; a group with no choice uses its
 * default, and the group that holds the current page is always open so the active item is never hidden.
 */

export const NAV_STATE_KEY = "gp_nav_groups";

export type NavGroupState = Record<string, boolean>;

export function parseNavState(raw: string | null): NavGroupState {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: NavGroupState = {};
    for (const [k, v] of Object.entries(value)) if (typeof v === "boolean") out[k] = v;
    return out;
  } catch {
    return {};
  }
}

export function isGroupOpen(state: NavGroupState, label: string, defaultOpen: boolean, holdsActive: boolean): boolean {
  if (holdsActive) return true;
  return state[label] ?? defaultOpen;
}

/** The state after the user toggles a group that is currently shown as `currentlyOpen`. */
export function toggleGroup(state: NavGroupState, label: string, currentlyOpen: boolean): NavGroupState {
  return { ...state, [label]: !currentlyOpen };
}
