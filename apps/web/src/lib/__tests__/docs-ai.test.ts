import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AI_JOBS, DOC_ROLES, JOB_HINT, JOB_LABEL, LEAD_FACING_JOBS, ROLE_HINT, ROLE_LABEL, aiFilterActive, emptyAiFilter, isLeadFacing, matchesAiFilter } from "../docs-ai";
import { buildTree } from "../../components/docs/DocsTree";
import type { DocTree } from "../api/docs-api";

describe("docs AI vocabulary", () => {
  it("equals the api-server lists (roles, jobs and the lead facing jobs)", () => {
    const server = fs.readFileSync(path.resolve(__dirname, "../../../../appwrite-functions/api-server/src/lib/doc-ai.ts"), "utf8");
    const list = (name: string) => [...new RegExp(`export const ${name}[^=]*= \\[([^\\]]*)\\]`).exec(server)![1]!.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect([...DOC_ROLES]).toEqual(list("DOC_ROLES"));
    expect([...AI_JOBS]).toEqual(list("AI_JOBS"));
    expect([...LEAD_FACING_JOBS]).toEqual(list("LEAD_FACING_JOBS"));
    expect(list("LEAD_FACING_JOBS")).toEqual(["outreach_replies", "booking"]);
  });
  it("labels and explains every role and job in one line", () => {
    for (const r of DOC_ROLES) { expect(ROLE_LABEL[r]).toBeTruthy(); expect(ROLE_HINT[r]).toBeTruthy(); }
    for (const j of AI_JOBS) { expect(JOB_LABEL[j]).toBeTruthy(); expect(JOB_HINT[j].length).toBeGreaterThan(20); }
    expect(isLeadFacing("booking")).toBe(true);
    expect(isLeadFacing("copilot")).toBe(false);
  });
});

describe("docs list AI filter", () => {
  const docs = [
    { id: "a", folder_id: null, title: "Playbook", icon: null, position: 0, visibility: "workspace", created_by: "u", archived_at: null, updated_at: "", doc_role: "playbook", ai_jobs: ["copilot", "outreach_replies"] },
    { id: "b", folder_id: "f1", title: "Pricing", icon: null, position: 0, visibility: "workspace", created_by: "u", archived_at: null, updated_at: "", doc_role: "pricing", ai_jobs: ["copilot"] },
    { id: "c", folder_id: null, title: "Notes", icon: null, position: 0, visibility: "workspace", created_by: "u", archived_at: null, updated_at: "", doc_role: null, ai_jobs: [] },
    { id: "d", folder_id: "f2", title: "Empty folder doc", icon: null, position: 0, visibility: "workspace", created_by: "u", archived_at: null, updated_at: "" },
  ] as DocTree["docs"];
  const tree: DocTree = { folders: [{ id: "f1", parent_id: null, name: "Sales", position: 0 }, { id: "f2", parent_id: null, name: "Other", position: 1 }], docs };
  const ids = (t: ReturnType<typeof buildTree>) => [...t.docs.map((d) => d.id), ...t.folders.flatMap((f) => f.docs.map((d) => d.id))].sort();

  it("matches by role, by every selected job, and by 'not tagged'", () => {
    expect(docs.filter((d) => matchesAiFilter(d, { role: "playbook", jobs: [], untagged: false })).map((d) => d.id)).toEqual(["a"]);
    expect(docs.filter((d) => matchesAiFilter(d, { role: null, jobs: ["copilot"], untagged: false })).map((d) => d.id)).toEqual(["a", "b"]);
    expect(docs.filter((d) => matchesAiFilter(d, { role: null, jobs: ["copilot", "outreach_replies"], untagged: false })).map((d) => d.id)).toEqual(["a"]);
    expect(docs.filter((d) => matchesAiFilter(d, { role: null, jobs: [], untagged: true })).map((d) => d.id)).toEqual(["c", "d"]);
    expect(aiFilterActive(emptyAiFilter())).toBe(false);
  });
  it("keeps the tree intact: with no filter nothing changes, with one the empty folders are hidden and the rest stay nested", () => {
    expect(ids(buildTree(tree, ""))).toEqual(["a", "b", "c", "d"]);
    expect(buildTree(tree, "").folders.map((f) => f.folder.name)).toEqual(["Sales", "Other"]);
    const filtered = buildTree(tree, "", { role: "pricing", jobs: [], untagged: false });
    expect(ids(filtered)).toEqual(["b"]);
    expect(filtered.folders.map((f) => f.folder.name)).toEqual(["Sales"]);
    expect(ids(buildTree(tree, "play", { role: null, jobs: ["copilot"], untagged: false }))).toEqual(["a"]);
  });
});
