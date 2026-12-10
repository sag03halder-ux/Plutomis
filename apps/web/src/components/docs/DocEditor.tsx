"use client";

/**
 * The editor surface of a doc: TipTap with the slash menu, @mentions as chips, a bubble menu for marks and links.
 * It reads `initialContent` once (the parent remounts it with a new key to load other content), reports every
 * change through onChange, and never saves anything itself.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import type { AnyExtension } from "@tiptap/core";
import { BubbleMenu } from "@tiptap/react/menus";
import { BoldIcon, CheckIcon, CodeIcon, HighlighterIcon, ItalicIcon, LinkIcon, StrikethroughIcon, UnlinkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import type { DocNode } from "@/lib/api/docs-api";
import { entityHref } from "@/lib/docs/doc-json";
import { buildDocExtensions, type LiveBinding } from "./extensions";
import "./doc-editor.css";

interface Props {
  initialContent: DocNode;
  editable: boolean;
  onChange: (json: DocNode) => void;
  onReady?: (editor: Editor) => void;
  className?: string;
  /** live co-editing: content comes from the shared Y.Doc instead of `initialContent`, and `onChange` is not called */
  live?: LiveBinding;
}

function BubbleButton({ active, label, onClick, children }: { active?: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn("size-8", active && "bg-accent text-accent-foreground")}
    >
      {children}
    </Button>
  );
}

function safeUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const withProtocol = /^(https?:\/\/|mailto:|\/)/i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withProtocol, window.location.origin);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? withProtocol : null;
  } catch {
    return null;
  }
}

// Module level on purpose: new objects or functions on every render make the menu re-register itself in a loop.
const BUBBLE_OPTIONS = { placement: "top" } as const;
const shouldShowBubble = ({ editor: e, state }: { editor: Editor; state: Editor["state"] }) =>
  e.isEditable && !state.selection.empty && !e.isActive("mention") && !e.isActive("codeBlock");

function SelectionMenu({ editor }: { editor: Editor }) {
  const [linkMode, setLinkMode] = useState(false);
  const [url, setUrl] = useState("");

  // the link field belongs to one selection: closing the menu (selection collapsed) resets it
  const collapsed = editor.state.selection.empty;
  useEffect(() => {
    if (collapsed) setLinkMode(false);
  }, [collapsed]);

  const startLink = () => {
    setUrl((editor.getAttributes("link").href as string | undefined) ?? "");
    setLinkMode(true);
  };
  const applyLink = () => {
    const href = safeUrl(url);
    if (href) editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    setLinkMode(false);
  };

  return (
    <BubbleMenu
      editor={editor}
      options={BUBBLE_OPTIONS}
      shouldShow={shouldShowBubble}
    >
      <div className="flex items-center gap-0.5 rounded-lg border bg-background p-1 shadow-lg" role="toolbar" aria-label="Format selection">
        {linkMode ? (
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              applyLink();
            }}
          >
            <Input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Paste a link" aria-label="Link address" className="h-8 w-56" onKeyDown={(e) => e.key === "Escape" && setLinkMode(false)} />
            <Button type="submit" size="icon" className="size-8" aria-label="Apply link"><CheckIcon /></Button>
          </form>
        ) : (
          <>
            <BubbleButton label="Bold" active={editor.isActive("bold")} onClick={() => editor.chain().focus().toggleBold().run()}><BoldIcon /></BubbleButton>
            <BubbleButton label="Italic" active={editor.isActive("italic")} onClick={() => editor.chain().focus().toggleItalic().run()}><ItalicIcon /></BubbleButton>
            <BubbleButton label="Strikethrough" active={editor.isActive("strike")} onClick={() => editor.chain().focus().toggleStrike().run()}><StrikethroughIcon /></BubbleButton>
            <BubbleButton label="Code" active={editor.isActive("code")} onClick={() => editor.chain().focus().toggleCode().run()}><CodeIcon /></BubbleButton>
            <BubbleButton label="Highlight" active={editor.isActive("highlight")} onClick={() => editor.chain().focus().toggleHighlight().run()}><HighlighterIcon /></BubbleButton>
            <span className="mx-0.5 h-5 w-px bg-border" />
            {editor.isActive("link") ? (
              <BubbleButton label="Remove link" onClick={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}><UnlinkIcon /></BubbleButton>
            ) : (
              <BubbleButton label="Add link" onClick={startLink}><LinkIcon /></BubbleButton>
            )}
          </>
        )}
      </div>
    </BubbleMenu>
  );
}

/**
 * A live editor needs the collaboration extensions, which are a chunk of their own (live-extensions.ts); the editor is created once
 * they are here. The autosave editor creates itself at once and never loads that chunk.
 */
export function DocEditor(props: Props) {
  const [liveExtensions, setLiveExtensions] = useState<AnyExtension[] | null>(null);
  const live = props.live;
  const liveRef = useRef(live);
  useEffect(() => {
    if (!liveRef.current) return;
    let cancelled = false;
    void import("./live-extensions").then((m) => { if (!cancelled && liveRef.current) setLiveExtensions(m.buildLiveExtensions(liveRef.current)); });
    return () => { cancelled = true; };
  }, []);
  if (live && !liveExtensions) return <div className="min-h-[320px]" aria-busy="true" data-testid="live-editor-loading" />;
  return <DocEditorCore {...props} liveExtensions={liveExtensions ?? undefined} />;
}

function DocEditorCore({ initialContent, editable, onChange, onReady, className, live, liveExtensions }: Props & { liveExtensions?: AnyExtension[] }) {
  const navigate = useNavigate();
  const { data: members = [] } = useWorkspaceMembers();
  const membersRef = useRef(members);
  membersRef.current = members;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const initial = useRef(initialContent);
  const liveRef = useRef(live);

  const extensions = useMemo(
    () => buildDocExtensions({ getMembers: () => membersRef.current }, "Write something, or type / for blocks and @ to mention a person or record", liveRef.current, liveExtensions),
    [],
  );

  const editor = useEditor({
    extensions,
    // a live editor reads its content from the Y.Doc; passing content as well would write it into the shared doc a second time
    ...(liveRef.current ? {} : { content: initial.current }),
    editable,
    shouldRerenderOnTransaction: true,
    onUpdate: ({ editor: e }) => { if (!liveRef.current) onChangeRef.current(e.getJSON() as DocNode); },
    editorProps: {
      attributes: { class: "focus:outline-none", "aria-label": "Document body" },
      handleClickOn: (_view, _pos, node, _nodePos, event) => {
        if (node.type.name !== "mention") return false;
        if (node.attrs.unavailable) return true;
        const href = (node.attrs.href as string | null) ?? entityHref(String(node.attrs.entityType), String(node.attrs.entityId));
        if (!href) return true;
        event.preventDefault();
        navigate(href);
        return true;
      },
    },
  });

  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  useEffect(() => {
    if (editor && onReady) onReady(editor);
  }, [editor, onReady]);

  if (!editor) return null;
  return (
    <div className={cn("doc-editor", className)} data-readonly={!editable}>
      {editable && <SelectionMenu editor={editor} />}
      <EditorContent editor={editor} />
    </div>
  );
}
