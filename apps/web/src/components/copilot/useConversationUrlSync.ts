import { useEffect, useRef } from "react";
import { withConversation } from "@/lib/copilot-layout";

type Chat = { conversationId: string | null; openConversation: (id: string) => Promise<void> | void };
type SetParams = (next: URLSearchParams, opts?: { replace?: boolean }) => void;

/**
 * The full Pluto page keeps `?conversation=<id>` and the open chat in step, so the link can be shared and survives a reload.
 *
 * The URL is only READ when it moved by itself (a link, Back, a pasted address), never when it merely lags behind the chat. Picking an old chat changes
 * the chat first and the URL a render later; reading that stale URL as "open the previous chat" made the two pull each other back and forth for ever
 * (the page flipped between the new chat and the old one, 2026-11-16). `urlSeen` is the last URL value the page read or wrote itself.
 */
export function useConversationUrlSync({ workspaceId, paramConversation, chat, setParams, search = () => window.location.search }: {
  workspaceId: string | null | undefined;
  paramConversation: string | null;
  chat: Chat;
  setParams: SetParams;
  /** the current query string (injectable for tests) */
  search?: () => string;
}) {
  const urlSeen = useRef<string | null | undefined>(undefined);
  // the URL moved by itself: open the chat it names
  useEffect(() => {
    if (!workspaceId || paramConversation === urlSeen.current) return;
    urlSeen.current = paramConversation;
    if (paramConversation && paramConversation !== chat.conversationId) void chat.openConversation(paramConversation);
  }, [workspaceId, paramConversation, chat]);
  // the chat changed: the URL follows (and the page remembers its own write, so the effect above never reads it back as a request)
  const lastId = useRef(chat.conversationId);
  useEffect(() => {
    if (chat.conversationId === lastId.current) return;
    lastId.current = chat.conversationId;
    urlSeen.current = chat.conversationId;
    const next = withConversation(search(), chat.conversationId);
    if (next !== search()) setParams(new URLSearchParams(next), { replace: true });
  }, [chat.conversationId, setParams, search]);
  // arriving with a conversation already open (from the side panel): put it in the URL
  useEffect(() => {
    if (chat.conversationId && !paramConversation) {
      urlSeen.current = chat.conversationId;
      setParams(new URLSearchParams(withConversation(search(), chat.conversationId)), { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
