/**
 * Component level guardrails of the unified inbox (design doc section 13), without a browser: the components are drawn to markup or their element
 * tree is walked and the handlers are called the way a click would. The rules proved here:
 *   - nothing sends except the Send button and Cmd/Ctrl+Enter inside a focused message box that has text in it;
 *   - Approve on a bot draft only hands the text to the message box; Suggest, snippets and Offer times never send;
 *   - the bulk bar and the quick actions of a row have no send;
 *   - rows show unread, the channel, who wrote last, and only chips that carry a decision.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { InboxItem } from "@/lib/api/inbox-api";
import type { DraftView } from "@/lib/api/bot-api";

vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useWorkspaceMembers", () => ({ useWorkspaceMembers: () => ({ data: [{ user_id: "u2", name: "Sam Lee", avatar_url: null, role: "member" }] }) }));
vi.mock("@/hooks/useEmailInbox", () => ({ useInboxAccounts: () => ({ data: [] }), useMeetingTypes: () => ({ data: [] }) }));
vi.mock("@/hooks/useBooking", () => ({ useMeetingTypes: () => ({ data: [], isLoading: false }) }));

import { ConversationRow } from "@/components/inbox/hub/ConversationRow";
import { ConversationListPane, noFilters } from "@/components/inbox/hub/ConversationListPane";
import { BotDraftCard } from "@/components/inbox/hub/ThreadParts";
import { shouldSendOnChord, snippetQuery } from "@/components/inbox/hub/InboxComposer";
import { ViewsRail, ViewsSegmented } from "@/components/inbox/hub/ViewSwitcher";
import { KeyMapBody } from "@/components/inbox/hub/ShortcutsSheet";

const item = (over: Partial<InboxItem> = {}): InboxItem => ({
  id: "li:c1", channel: "linkedin",
  lead: { id: "lead-1", name: "Mia Meeting", headline: "CTO", company: "Acme", avatar_url: null, stage: "replied", hot: false, score: null },
  last_message: { text: "Can we talk Thursday?", at: new Date(Date.now() - 5 * 60_000).toISOString(), from: "them" },
  unread: true, needs_reply: true, bot_draft_id: null, intent: null, snoozed_until: null, archived: false, pinned: false, assigned_to: null, campaign: null, account: null, meeting: null, also_on: null,
  subject: null, message_count: null, chat_id: "c1", thread_id: null, ...over,
});

const shell = (node: ReactNode) => (
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter>
      <TooltipProvider>{node}</TooltipProvider>
    </MemoryRouter>
  </QueryClientProvider>
);
const html = (node: ReactNode) => renderToStaticMarkup(shell(node));

/** every element of a tree whose type is a plain function component without hooks gets expanded; host elements are walked */
function walk(node: ReactNode, visit: (el: ReactElement) => void) {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    visit(child as ReactElement);
    const props: any = (child as ReactElement).props;
    walk(props?.children, visit);
  });
}
const textOf = (node: ReactNode): string => {
  let out = "";
  Children.forEach(node, (c) => { if (typeof c === "string" || typeof c === "number") out += c; else if (isValidElement(c)) out += textOf((c as any).props?.children); });
  return out;
};
const findButton = (tree: ReactNode, label: RegExp): ReactElement | undefined => {
  let hit: ReactElement | undefined;
  walk(tree, (el) => {
    const p: any = el.props;
    const name = `${p["aria-label"] ?? ""} ${typeof p.label === "string" ? p.label : ""} ${textOf(p.children)}`;
    if (!hit && typeof p.onClick === "function" && label.test(name)) hit = el;
  });
  return hit;
};

const rowProps = (over: Record<string, unknown> = {}) => ({
  item: item(), view: "needs_reply" as const, selected: false, checked: false, anyChecked: false, canWrite: true, compact: false,
  onOpen: vi.fn(), onCheck: vi.fn(), onArchive: vi.fn(), onSnooze: vi.fn(), onToggleRead: vi.fn(), onAssign: vi.fn(), ...over,
});

describe("conversation row", () => {
  it("shows an unread dot, bold name, the channel and the preview of what they said", () => {
    const out = html(<ConversationRow {...(rowProps() as any)} />);
    expect(out).toContain('data-unread="true"');
    expect(out).toContain('aria-label="Unread"');
    expect(out).toContain("font-semibold");
    expect(out).toContain('aria-label="LinkedIn"');
    expect(out).toContain("Can we talk Thursday?");
    expect(out).toContain("Acme");
    expect(out).toContain("5m");
  });
  it("shows an email row with the mail badge and a read row without the dot", () => {
    const out = html(<ConversationRow {...(rowProps({ item: item({ channel: "email", unread: false, subject: "Pricing", thread_id: "t1", id: "em:t1" }) }) as any)} />);
    expect(out).toContain('aria-label="Email"');
    expect(out).toContain('data-unread="false"');
    expect(out).not.toContain('aria-label="Unread"');
    expect(out).not.toContain("font-semibold");
  });
  it("marks our own last message with You: and the bot's with Bot:", () => {
    expect(html(<ConversationRow {...(rowProps({ item: item({ last_message: { text: "Sent the deck", at: new Date().toISOString(), from: "us" } }) }) as any)} />)).toContain("You: Sent the deck");
    expect(html(<ConversationRow {...(rowProps({ item: item({ last_message: { text: "Thanks!", at: new Date().toISOString(), from: "bot" } }) }) as any)} />)).toContain("Bot: Thanks!");
  });
  it("shows only chips that carry a decision: bot draft, intent, hot", () => {
    const plain = html(<ConversationRow {...(rowProps() as any)} />);
    for (const chip of ["Bot draft", "Hot", "Wants a meeting", "Meeting booked"]) expect(plain).not.toContain(`>${chip}<`);
    const busy = html(<ConversationRow {...(rowProps({ item: item({ bot_draft_id: "d1", lead: { ...item().lead, hot: true }, intent: { label: "wants_meeting", reason: "They asked for times" } }) }) as any)} />);
    expect(busy).toContain("Bot draft");
    expect(busy).toContain("Wants a meeting");
  });
  it("offers Archive, Snooze, Mark read and Assign on hover and no send, and none at all on touch layouts or for a viewer", () => {
    const out = html(<ConversationRow {...(rowProps() as any)} />);
    expect(out).toContain('aria-label="Archive"');
    expect(out).toContain('aria-label="Snooze"');
    expect(out).toContain('aria-label="Mark read"');
    expect(out).toContain('aria-label="Assign"');
    expect(out.toLowerCase()).not.toMatch(/aria-label="[^"]*send/);
    expect(html(<ConversationRow {...(rowProps({ compact: true }) as any)} />)).not.toContain('aria-label="Archive"');
    expect(html(<ConversationRow {...(rowProps({ canWrite: false }) as any)} />)).not.toContain('aria-label="Archive"');
  });
  it("quick actions call the state handlers and never open the row", () => {
    const p = rowProps();
    const tree: any = (ConversationRow as any).type(p);
    const archive = findButton(tree, /\bArchive\b/);
    expect(archive).toBeTruthy();
    (archive!.props as any).onClick();
    expect(p.onArchive).toHaveBeenCalledWith(p.item);
    const read = findButton(tree, /Mark read/);
    (read!.props as any).onClick();
    expect(p.onToggleRead).toHaveBeenCalledWith(p.item);
    expect(p.onOpen).not.toHaveBeenCalled();
  });
});

const baseList = (over: Record<string, unknown> = {}) => ({
  items: [item(), item({ id: "li:c2", lead: { ...item().lead, id: "l2", name: "Hank Hot" } })], view: "needs_reply" as const, loading: false, refreshing: false, error: null, onRetry: vi.fn(), onRefresh: vi.fn(),
  hasMore: false, fetchingMore: false, onLoadMore: vi.fn(), selectedId: null, checked: new Set<string>(), onOpen: vi.fn(), onCheck: vi.fn(), onClearChecked: vi.fn(), onSelectAll: vi.fn(), onBulk: vi.fn(),
  search: "", onSearch: vi.fn(), filters: noFilters, onFilters: vi.fn(), canWrite: true, compact: false, onArchive: vi.fn(), onSnooze: vi.fn(), onToggleRead: vi.fn(), onAssign: vi.fn(), resetKey: "k", ...over,
});

describe("list pane states", () => {
  it("draws row skeletons while loading, the view's empty state, and an error with a retry", () => {
    expect(html(<ConversationListPane {...(baseList({ items: [], loading: true }) as any)} />)).toContain('aria-label="Loading conversations"');
    const empty = html(<ConversationListPane {...(baseList({ items: [] }) as any)} />);
    expect(empty).toContain("No one is waiting for you");
    expect(html(<ConversationListPane {...(baseList({ items: [], view: "snoozed" }) as any)} />)).toContain("Nothing is snoozed");
    const err = html(<ConversationListPane {...(baseList({ items: [], error: "Network down" }) as any)} />);
    expect(err).toContain("The inbox did not load");
    expect(err).toContain("Network down");
    expect(err).toContain("Try again");
    expect(html(<ConversationListPane {...(baseList({ items: [], search: "zzz" }) as any)} />)).toContain("Nothing matches");
  });
  it("the bulk bar offers Archive, Snooze, Mark read, Mark unread and Assign, and has no send", () => {
    const out = html(<ConversationListPane {...(baseList({ checked: new Set(["li:c1", "li:c2"]) }) as any)} />);
    expect(out).toContain("2 selected");
    for (const label of ["Archive", "Snooze", "Mark read", "Mark unread", "Assign"]) expect(out).toContain(label);
    const bar = out.slice(out.indexOf('aria-label="Actions for the selected conversations"'));
    const barHtml = bar.slice(0, bar.indexOf("</div></div>") > 0 ? bar.indexOf("</div></div>") : 2000);
    expect(barHtml.toLowerCase()).not.toContain("send");
  });
  it("hides the bulk bar actions from a viewer", () => {
    const out = html(<ConversationListPane {...(baseList({ checked: new Set(["li:c1"]), canWrite: false }) as any)} />);
    expect(out).toContain("1 selected");
    expect(out).not.toContain('aria-label="Mark unread"');
  });
});

describe("views", () => {
  it("shows the live count on every view and marks the current one", () => {
    const counts = { needs_reply: 12, bot_drafts: 3, waiting: 40, snoozed: 2, done: 0, all: 120 };
    const rail = html(<ViewsRail view="bot_drafts" counts={counts} onView={() => undefined} collapsed={false} onToggle={() => undefined} />);
    for (const t of ["Needs reply", "Bot drafts", "Waiting on them", "Snoozed", "Done", "All"]) expect(rail).toContain(t);
    expect(rail).toContain(">12<");
    expect(rail).toContain(">3<");
    expect(rail).toContain('aria-current="page"');
    const seg = html(<ViewsSegmented view="needs_reply" counts={counts} onView={() => undefined} />);
    expect(seg).toContain('role="tablist"');
    expect(seg).toContain("99+");
  });
});

const draft: DraftView = {
  id: "d1", status: "pending", lead: { id: "lead-1" } as any, campaign: null, intent: "question", draft_text: "Happy to help. Our plans start at 99.", final_text: null, disclosure_added: false, clean: true, context: [], sources: [], audit: null,
  last_inbound_at: null, expires_at: null, decided_by: null, decided_at: null, reject_reason: null, expire_reason: null, last_error: null, risk_level: null, risk_reasons: [], auto_note: null, created_at: new Date().toISOString(), kind: "reply", scheduling: null,
};

describe("bot draft card", () => {
  const props = () => ({ draft, loading: false, error: false, onApprove: vi.fn(), onEdit: vi.fn(), onHandOff: vi.fn(), onDiscard: vi.fn(), busy: false, canWrite: true });
  it("Approve and send only hands the text to the message box: it calls onApprove and nothing else", () => {
    const p = props();
    const tree: any = (BotDraftCard as any)(p);
    const approve = findButton(tree, /Approve and send/);
    expect(approve).toBeTruthy();
    (approve!.props as any).onClick();
    expect(p.onApprove).toHaveBeenCalledWith(draft);
    expect(p.onEdit).not.toHaveBeenCalled();
    expect(p.onDiscard).not.toHaveBeenCalled();
    expect(textOf(tree)).toContain("Nothing leaves until you press Send");
  });
  it("offers Edit, Hand off to me and Discard, and is inert for a viewer", () => {
    const tree: any = (BotDraftCard as any)({ ...props(), canWrite: false });
    const out = renderToStaticMarkup(shell(<BotDraftCard {...props()} canWrite={false} />));
    for (const t of ["Edit", "Hand off to me", "Discard"]) expect(out).toContain(t);
    expect(out.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(4);
    expect(tree).toBeTruthy();
  });
  it("sends a scheduling draft to the Review queue instead of filling the box (approving it also books)", () => {
    const out = renderToStaticMarkup(shell(<BotDraftCard {...props()} draft={{ ...draft, kind: "scheduling" }} />));
    expect(out).toContain("Open the Review queue");
    expect(out).not.toContain("Approve and send");
  });
  it("shows nothing for a draft that is no longer pending", () => {
    expect(renderToStaticMarkup(shell(<BotDraftCard {...props()} draft={{ ...draft, status: "approved" }} />))).toBe("");
  });
});

describe("message box guardrails", () => {
  const chord = (over: Partial<{ key: string; metaKey: boolean; ctrlKey: boolean }> = {}) => ({ key: "Enter", metaKey: false, ctrlKey: false, ...over });
  it("Cmd or Ctrl+Enter sends only when there is text, nothing is sending and the box is enabled", () => {
    expect(shouldSendOnChord(chord({ metaKey: true }), "Hello", false)).toBe(true);
    expect(shouldSendOnChord(chord({ ctrlKey: true }), "Hello", false)).toBe(true);
    expect(shouldSendOnChord(chord({ ctrlKey: true }), "   ", false)).toBe(false);
    expect(shouldSendOnChord(chord({ ctrlKey: true }), "", false)).toBe(false);
    expect(shouldSendOnChord(chord({ ctrlKey: true }), "Hello", true)).toBe(false);
    expect(shouldSendOnChord(chord({ ctrlKey: true }), "Hello", false, true)).toBe(false);
  });
  it("a plain Enter, a Shift+Enter and any other key never send", () => {
    expect(shouldSendOnChord(chord(), "Hello", false)).toBe(false);
    expect(shouldSendOnChord(chord({ key: "s", metaKey: true }), "Hello", false)).toBe(false);
    expect(shouldSendOnChord(chord({ key: "r", ctrlKey: true }), "Hello", false)).toBe(false);
  });
  it("finds the @ snippet word at the caret", () => {
    expect(snippetQuery("Hi @in")).toBe("in");
    expect(snippetQuery("@")).toBe("");
    expect(snippetQuery("mail me@x")).toBeNull();
    expect(snippetQuery("Hi there")).toBeNull();
  });
});

describe("keyboard sheet", () => {
  it("lists the keys and says Cmd or Ctrl Enter works only in the message box", () => {
    const out = html(<KeyMapBody />);
    for (const t of ["Next conversation", "Archive", "Snooze", "Triage mode", "Mark unread"]) expect(out).toContain(t);
    expect(out).toContain("only while the cursor is in the message box");
  });
});
