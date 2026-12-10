/**
 * The TipTap extensions behind a doc: StarterKit (with links), task lists, tables, highlight, typography, a
 * callout block, @mentions stored as { entityType, entityId, label } and the slash command menu.
 * Everything here is an official MIT @tiptap package except the two small nodes written in this file.
 */

import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Highlight from "@tiptap/extension-highlight";
import Typography from "@tiptap/extension-typography";
import Mention from "@tiptap/extension-mention";
import { TableKit } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Extension, Node, mergeAttributes, type AnyExtension, type Editor } from "@tiptap/core";
import type * as Y from "yjs";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import { docsApi } from "@/lib/api/docs-api";
import { filterMembers } from "@/lib/members";
import type { WorkspaceMember } from "@/lib/api/workspace-members-api";
import { MentionMenu, type MentionItem } from "./MentionMenu";
import { SlashMenu, filterSlashItems, type SlashItem } from "./SlashMenu";
import { suggestionRender } from "./suggestion-popup";

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: "info",
        parseHTML: (el) => el.getAttribute("data-kind") ?? "info",
        renderHTML: (attrs) => ({ "data-kind": attrs.kind }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-callout]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-callout": "", class: "doc-callout" }), 0];
  },
});

const SlashCommand = Extension.create<{ pluginKey: PluginKey }>({
  name: "slashCommand",
  addOptions() {
    return { pluginKey: new PluginKey("docSlashCommand") };
  },
  addProseMirrorPlugins() {
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey: this.options.pluginKey,
        char: "/",
        startOfLine: false,
        allowedPrefixes: [" ", "\n"],
        items: ({ query }) => filterSlashItems(query),
        command: ({ editor, range, props }) => props.run(editor, range),
        render: suggestionRender<SlashItem>(SlashMenu),
      }),
    ];
  },
});

export interface MentionSources {
  /** Current members, read at the moment someone types @. */
  getMembers: () => WorkspaceMember[];
  /** Where a chip leads, for the click handler. */
  onOpen?: (href: string) => void;
}

const DocMention = Mention.extend({
  addAttributes() {
    return {
      entityType: { default: null, parseHTML: (el) => el.getAttribute("data-entity-type"), renderHTML: (a) => (a.entityType ? { "data-entity-type": a.entityType } : {}) },
      entityId: { default: null, parseHTML: (el) => el.getAttribute("data-entity-id"), renderHTML: (a) => (a.entityId ? { "data-entity-id": a.entityId } : {}) },
      label: { default: null, parseHTML: (el) => el.getAttribute("data-label"), renderHTML: (a) => (a.label ? { "data-label": a.label } : {}) },
      unavailable: { default: false, renderHTML: (a) => (a.unavailable ? { "data-unavailable": "true" } : {}) },
      href: { default: null, rendered: false },
    };
  },
});

let searchToken = 0;

function mentionExtension(sources: MentionSources) {
  return DocMention.configure({
    HTMLAttributes: { class: "doc-mention" },
    renderText: ({ node }) => `@${node.attrs.label ?? ""}`,
    renderHTML: ({ node, options }) => ["span", mergeAttributes(options.HTMLAttributes, { "data-type": "mention" }), `@${node.attrs.label ?? ""}`],
    suggestion: {
      char: "@",
      pluginKey: new PluginKey("docMention"),
      allowedPrefixes: [" ", "\n", "("],
      debounce: 120,
      items: async ({ query }): Promise<MentionItem[]> => {
        const members: MentionItem[] = filterMembers(sources.getMembers(), query)
          .slice(0, 5)
          .map((m) => ({ type: "user", id: m.user_id, label: m.name, avatar_url: m.avatar_url }));
        const mine = ++searchToken;
        let records: MentionItem[] = [];
        try {
          records = (await docsApi.mentions(query)).items.map((r) => ({ type: r.type, id: r.id, label: r.label, icon: r.icon }));
        } catch {
          // members alone still work
        }
        return mine === searchToken ? [...members, ...records] : members;
      },
      command: ({ editor, range, props }) => {
        const item = props as unknown as MentionItem;
        const href = item.type === "doc" ? `/docs/${item.id}` : null;
        editor
          .chain()
          .focus()
          .insertContentAt(range, [
            { type: "mention", attrs: { entityType: item.type, entityId: item.id, label: item.label, unavailable: false, href } },
            { type: "text", text: " " },
          ])
          .run();
      },
      render: suggestionRender<MentionItem>(MentionMenu),
    },
  });
}

/** What turns the editor into a live one: the shared Y.Doc and the provider whose awareness carries presence. */
export interface LiveBinding {
  ydoc: Y.Doc;
  provider: { awareness: unknown };
  /** shown on this person's own awareness state until the server stamps the real one */
  user: { name: string };
}

export function buildDocExtensions(sources: MentionSources, placeholder: string, live?: LiveBinding, liveExtensions: AnyExtension[] = []) {
  return [
    StarterKit.configure({
      // the collaboration extension brings its own undo (it must only undo this person's changes)
      ...(live ? { undoRedo: false as const } : {}),
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: false, autolink: true, defaultProtocol: "https", HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" } },
    }),
    Placeholder.configure({ placeholder: ({ node }) => (node.type.name === "paragraph" ? placeholder : "") }),
    Highlight,
    Typography,
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    Callout,
    mentionExtension(sources),
    SlashCommand,
    // the collaboration extensions come from their own chunk (live-extensions.ts), loaded only for a live doc
    ...liveExtensions,
  ];
}

export type DocEditor = Editor;
