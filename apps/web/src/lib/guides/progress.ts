/**
 * What a person has done in the Guides: tours finished, guides read, checklist items ticked, path steps they marked themselves, and
 * whether the guide was helpful. It lives in this browser only (localStorage, like pins and the sidebar state): nothing is sent anywhere.
 * Every read and write is wrapped, so a blocked or full storage never breaks a page: it just forgets.
 *
 * Two records: one per person and workspace (tours, read, ticks, marks) and one per person (the welcome dialog, "was this helpful").
 */

export interface WorkspaceProgress {
  v: 1;
  tours: string[];
  read: string[];
  /** guide slug -> indexes of the ticked checklist items, per checklist block as "block:item" */
  checks: Record<string, string[]>;
  /** path steps the person marked as done themselves */
  marked: string[];
}

export interface PersonProgress {
  v: 1;
  welcomeSeen: boolean;
  helpful: Record<string, "yes" | "no">;
}

export const emptyWorkspaceProgress = (): WorkspaceProgress => ({ v: 1, tours: [], read: [], checks: {}, marked: [] });
export const emptyPersonProgress = (): PersonProgress => ({ v: 1, welcomeSeen: false, helpful: {} });

export const workspaceKey = (userId: string | null | undefined, workspaceId: string | null | undefined) => `gp_guides_v1_${userId ?? "anon"}_${workspaceId ?? "none"}`;
export const personKey = (userId: string | null | undefined) => `gp_guides_person_v1_${userId ?? "anon"}`;

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 200) : []);

export function parseWorkspaceProgress(raw: string | null): WorkspaceProgress {
  if (!raw) return emptyWorkspaceProgress();
  try {
    const o = JSON.parse(raw) as Partial<WorkspaceProgress> | null;
    if (!o || typeof o !== "object") return emptyWorkspaceProgress();
    const checks: Record<string, string[]> = {};
    if (o.checks && typeof o.checks === "object") for (const [k, v] of Object.entries(o.checks)) checks[k] = strings(v);
    return { v: 1, tours: strings(o.tours), read: strings(o.read), checks, marked: strings(o.marked) };
  } catch {
    return emptyWorkspaceProgress();
  }
}

export function parsePersonProgress(raw: string | null): PersonProgress {
  if (!raw) return emptyPersonProgress();
  try {
    const o = JSON.parse(raw) as Partial<PersonProgress> | null;
    if (!o || typeof o !== "object") return emptyPersonProgress();
    const helpful: PersonProgress["helpful"] = {};
    if (o.helpful && typeof o.helpful === "object") for (const [k, v] of Object.entries(o.helpful)) if (v === "yes" || v === "no") helpful[k] = v;
    return { v: 1, welcomeSeen: o.welcomeSeen === true, helpful };
  } catch {
    return emptyPersonProgress();
  }
}

const add = (list: string[], id: string) => (list.includes(id) ? list : [...list, id]);
const drop = (list: string[], id: string) => list.filter((x) => x !== id);

export const withTourDone = (p: WorkspaceProgress, id: string): WorkspaceProgress => ({ ...p, tours: add(p.tours, id) });
export const withRead = (p: WorkspaceProgress, slug: string): WorkspaceProgress => ({ ...p, read: add(p.read, slug) });
export const withMarked = (p: WorkspaceProgress, step: string, on: boolean): WorkspaceProgress => ({ ...p, marked: on ? add(p.marked, step) : drop(p.marked, step) });
export function withCheck(p: WorkspaceProgress, slug: string, item: string, on: boolean): WorkspaceProgress {
  const cur = p.checks[slug] ?? [];
  return { ...p, checks: { ...p.checks, [slug]: on ? add(cur, item) : drop(cur, item) } };
}
export const withHelpful = (p: PersonProgress, slug: string, vote: "yes" | "no" | null): PersonProgress => {
  const helpful = { ...p.helpful };
  if (vote) helpful[slug] = vote; else delete helpful[slug];
  return { ...p, helpful };
};
