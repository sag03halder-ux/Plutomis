// @vitest-environment jsdom
/**
 * The Pluto page flipped between a new chat and an old one for ever when an old chat was picked (2026-11-16): the chat changed first, the URL a render
 * later, and the stale URL was read as "open the previous chat". These tests replay that sequence.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useConversationUrlSync } from "../useConversationUrlSync";

function setup(initial: { url: string | null; chatId: string | null }) {
  let url = initial.url;
  const chat = { conversationId: initial.chatId, openConversation: vi.fn(async (id: string) => { chat.conversationId = id; }) };
  const setParams = vi.fn((next: URLSearchParams) => { url = next.get("conversation"); });
  const search = () => (url ? `?conversation=${url}` : "");
  const hook = renderHook((p: { param: string | null; chatId: string | null }) =>
    useConversationUrlSync({ workspaceId: "ws", paramConversation: p.param, chat: { ...chat, conversationId: p.chatId }, setParams, search }),
    { initialProps: { param: initial.url, chatId: initial.chatId } });
  return { hook, chat, setParams, getUrl: () => url };
}

describe("useConversationUrlSync", () => {
  it("picking an old chat while the URL still names the new one never reopens the new one (the flip-flop)", () => {
    const { hook, chat, setParams, getUrl } = setup({ url: "new-1", chatId: "new-1" });
    // the person picks "old-9" in the history: the chat changes first, the URL still says new-1 on this render
    hook.rerender({ param: "new-1", chatId: "old-9" });
    expect(chat.openConversation).not.toHaveBeenCalled();
    expect(setParams).toHaveBeenCalledTimes(1);
    expect(getUrl()).toBe("old-9");
    // the URL catches up on the next render: still nothing is opened, nothing else is written
    hook.rerender({ param: "old-9", chatId: "old-9" });
    hook.rerender({ param: "old-9", chatId: "old-9" });
    expect(chat.openConversation).not.toHaveBeenCalled();
    expect(setParams).toHaveBeenCalledTimes(1);
  });

  it("a URL that moved by itself (a link, Back) opens that chat once", () => {
    const { hook, chat } = setup({ url: "a", chatId: "a" });
    hook.rerender({ param: "b", chatId: "a" });
    expect(chat.openConversation).toHaveBeenCalledTimes(1);
    expect(chat.openConversation).toHaveBeenCalledWith("b");
    hook.rerender({ param: "b", chatId: "b" });
    hook.rerender({ param: "b", chatId: "b" });
    expect(chat.openConversation).toHaveBeenCalledTimes(1);
  });

  it("opening the page from a shared link opens that chat", () => {
    const { chat } = setup({ url: "shared-7", chatId: null });
    expect(chat.openConversation).toHaveBeenCalledWith("shared-7");
  });

  it("a new chat clears the URL, and the cleared URL is not read back as a request", () => {
    const { hook, chat, getUrl } = setup({ url: "x", chatId: "x" });
    hook.rerender({ param: "x", chatId: null });
    expect(getUrl()).toBeNull();
    hook.rerender({ param: null, chatId: null });
    expect(chat.openConversation).not.toHaveBeenCalled();
  });

  it("arriving from the side panel with a chat open puts it in the URL", () => {
    const { setParams, getUrl } = setup({ url: null, chatId: "panel-3" });
    expect(setParams).toHaveBeenCalled();
    expect(getUrl()).toBe("panel-3");
  });
});
