"use client";

/**
 * Plumbing shared by the slash menu and the @ mention list: a React list rendered into the suggestion popup the
 * TipTap suggestion plugin positions for us. Focus stays in the editor, so the list exposes its keyboard handling
 * through a ref (see useListNav).
 */

import { useCallback, useEffect, useImperativeHandle, useState, type ForwardRefExoticComponent, type Ref, type RefAttributes } from "react";
import { ReactRenderer } from "@tiptap/react";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";

export interface SuggestionListHandle {
  onKeyDown: (event: KeyboardEvent) => boolean;
}

export interface SuggestionListProps<I> {
  items: I[];
  query: string;
  loading?: boolean;
  command: (item: I) => void;
}

/** Arrow keys move, Enter and Tab pick. Returns the active index and the imperative handle. */
export function useListNav<I>(items: I[], command: (item: I) => void, ref: Ref<SuggestionListHandle>) {
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [items]);
  const onKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (items.length === 0) return false;
      if (event.key === "ArrowDown") { setIndex((i) => (i + 1) % items.length); return true; }
      if (event.key === "ArrowUp") { setIndex((i) => (i - 1 + items.length) % items.length); return true; }
      if (event.key === "Enter" || event.key === "Tab") {
        const item = items[index];
        if (item) command(item);
        return true;
      }
      return false;
    },
    [items, index, command],
  );
  useImperativeHandle(ref, () => ({ onKeyDown }), [onKeyDown]);
  return { index, setIndex };
}

export function suggestionRender<I>(List: ForwardRefExoticComponent<SuggestionListProps<I> & RefAttributes<SuggestionListHandle>>) {
  return () => {
    let renderer: ReactRenderer<SuggestionListHandle, SuggestionListProps<I>> | null = null;
    let unmount: (() => void) | null = null;
    const toProps = (p: SuggestionProps<I, I>): SuggestionListProps<I> => ({ items: p.items, query: p.query, loading: p.loading, command: p.command });
    return {
      onStart: (props: SuggestionProps<I, I>) => {
        renderer = new ReactRenderer(List, { props: toProps(props), editor: props.editor });
        unmount = props.mount(renderer.element as HTMLElement);
      },
      onUpdate: (props: SuggestionProps<I, I>) => renderer?.updateProps(toProps(props)),
      onKeyDown: (props: SuggestionKeyDownProps) => renderer?.ref?.onKeyDown(props.event) ?? false,
      onExit: () => {
        unmount?.();
        unmount = null;
        renderer?.destroy();
        renderer = null;
      },
    };
  };
}
