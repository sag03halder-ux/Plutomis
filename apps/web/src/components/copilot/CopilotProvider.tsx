"use client";

/**
 * Pluto for the whole app: one name, one conversation, one entry point. It lives ABOVE the routes, so the conversation (and a half-typed message)
 * survives navigation, closing the panel and popping it out to the full page. It holds:
 *   - the workspace settings (name, switch, budget) that the header button, the panel title and the placeholders show,
 *   - whether the side panel is open (header button, Ctrl/Cmd+J) and which tab it shows,
 *   - the page context sent with every message: the screen from the URL plus the record a page registers (the lead open in the modal),
 *   - the approval inbox count for the badge.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useAuth } from "@/contexts/AuthContext";
import { useShortcuts } from "@/lib/shortcuts";
import { copilotApi, type Approvals, type CopilotSettingsView } from "@/lib/api/copilot-api";
import { proactiveApi } from "@/lib/api/proactive-api";
import type { PageContext } from "@/lib/api/agent-api";
import { contextFromLocation } from "./page-context";
import { focusActive, focusFromSearch, isCopilotPath, readFocusPreference, writeFocusPreference } from "@/lib/copilot-layout";
import { useCopilotChat, type CopilotChat } from "./useCopilotChat";

export type CopilotTab = "chat" | "today" | "approvals" | "interview";
export type CopilotEntity = { type: string; id: string };

interface CopilotValue {
  name: string;
  settings: CopilotSettingsView | undefined;
  /** the switch is off: the button explains instead of opening a chat that cannot answer */
  disabled: boolean;
  panelOpen: boolean;
  openPanel: (tab?: CopilotTab) => void;
  closePanel: () => void;
  togglePanel: () => void;
  tab: CopilotTab;
  setTab: (t: CopilotTab) => void;
  chat: CopilotChat;
  approvals: Approvals | undefined;
  approvalsLoading: boolean;
  /** today's briefing exists and the person has not opened it: a dot on the Briefing tab */
  briefingUnread: boolean;
  refreshApprovals: () => void;
  /** Focus mode on the full page: the app sidebar and top bar are hidden so only the chat is on screen. Remembered per person. */
  focusMode: boolean;
  /** focus mode is on AND this is Pluto page: what the layout reads */
  focusActive: boolean;
  setFocusMode: (on: boolean) => void;
  /** The page the person came from (for "Dock to side panel") and what Pluto keeps looking at while the full page is open. */
  returnTo: string | null;
  contextCarried: boolean;
  dropCarriedContext: () => void;
  registerEntity: (token: symbol, entity: CopilotEntity | null) => void;
  getContext: () => PageContext;
}

const CopilotContext = createContext<CopilotValue | null>(null);

export function CopilotProvider({ children }: { children: ReactNode }) {
  const { workspaceId } = useWorkspace();
  const { isSignedIn, user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [panelOpen, setPanelOpen] = useState(false);
  const [tab, setTab] = useState<CopilotTab>("chat");
  const [entities, setEntities] = useState<Map<symbol, CopilotEntity>>(new Map());
  const enabled = !!isSignedIn && !!workspaceId;
  const userId = user?.id ?? null;
  const [focusPref, setFocusPref] = useState<boolean>(() => readFocusPreference(userId));
  const [contextCarried, setContextCarried] = useState(true);
  const lastPage = useRef<{ ctx: PageContext; returnTo: string } | null>(null);
  const [returnTo, setReturnTo] = useState<string | null>(null);

  const settingsQ = useQuery({
    queryKey: ["copilot", workspaceId, "settings"],
    enabled,
    queryFn: () => copilotApi.settings(),
    staleTime: 60_000,
  });
  const approvalsQ = useQuery({
    queryKey: ["copilot", workspaceId, "approvals"],
    enabled,
    queryFn: () => copilotApi.approvals(),
    staleTime: 20_000,
    refetchInterval: 90_000,
    retry: false,
  });

  const briefingQ = useQuery({
    queryKey: ["copilot", workspaceId, "briefing", "daily"],
    enabled,
    queryFn: () => proactiveApi.currentBriefing("daily"),
    staleTime: 60_000,
    retry: false,
  });
  const briefingUnread = !!briefingQ.data?.briefing && !briefingQ.data.briefing.read_at && briefingQ.data.briefing.items.length > 0;

  const registerEntity = useCallback((token: symbol, entity: CopilotEntity | null) => {
    setEntities((prev) => {
      const next = new Map(prev);
      if (entity) next.set(token, entity);
      else next.delete(token);
      return next;
    });
  }, []);

  const locationRef = useRef(location);
  locationRef.current = location;
  const entitiesRef = useRef(entities);
  entitiesRef.current = entities;
  const carriedRef = useRef(contextCarried);
  carriedRef.current = contextCarried;
  const getContext = useCallback((): PageContext => {
    // on the full page Pluto keeps looking at the screen you came from (until you remove that chip)
    if (isCopilotPath(locationRef.current.pathname)) {
      if (carriedRef.current && lastPage.current) return lastPage.current.ctx;
      return { page: "copilot" };
    }
    const base = contextFromLocation(locationRef.current.pathname, locationRef.current.search);
    const last = [...entitiesRef.current.values()].pop(); // the record a page registered (a modal) wins over the URL
    return last ? { ...base, entity_type: last.type, entity_id: last.id } : base;
  }, []);

  const refreshApprovals = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["copilot", workspaceId, "approvals"] });
    void qc.invalidateQueries({ queryKey: ["copilot", workspaceId, "settings"] });
  }, [qc, workspaceId]);

  const chat = useCopilotChat(enabled ? workspaceId : null, getContext, refreshApprovals);

  const openPanel = useCallback((t?: CopilotTab) => {
    if (t) setTab(t);
    setPanelOpen(true);
  }, []);
  const closePanel = useCallback(() => setPanelOpen(false), []);
  const togglePanel = useCallback(() => setPanelOpen((o) => !o), []);

  // Ctrl or Cmd + J from every page, also while typing in a field
  useShortcuts([{ keys: "mod+j", allowInInput: true, handler: togglePanel }]);

  // the panel is for the page you are on: the full page shows the conversation itself
  const onFullPage = isCopilotPath(location.pathname);
  useEffect(() => {
    if (onFullPage) setPanelOpen(false);
  }, [onFullPage]);

  // remember the last screen outside Pluto page: the context the full page keeps, and where "Dock to side panel" goes back to
  useEffect(() => {
    if (onFullPage) return;
    const base = contextFromLocation(location.pathname, location.search);
    const entity = [...entities.values()].pop();
    lastPage.current = { ctx: entity ? { ...base, entity_type: entity.type, entity_id: entity.id } : base, returnTo: location.pathname + location.search };
    setReturnTo(lastPage.current.returnTo);
    setContextCarried(true);
  }, [onFullPage, location.pathname, location.search, entities]);

  // focus mode: the remembered choice is per person; ?focus=1 or ?focus=0 on Pluto page sets it
  useEffect(() => { setFocusPref(readFocusPreference(userId)); }, [userId]);
  const setFocusMode = useCallback((on: boolean) => {
    setFocusPref(on);
    writeFocusPreference(userId, on);
  }, [userId]);
  useEffect(() => {
    if (!onFullPage || !userId) return; // the choice is stored per person, so wait until we know who it is
    const fromUrl = focusFromSearch(location.search);
    if (fromUrl === null) return;
    setFocusMode(fromUrl);
    // the link did its job: drop the param so Esc, or a later change of the URL, is not undone by it
    const params = new URLSearchParams(location.search);
    params.delete("focus");
    const rest = params.toString();
    navigate({ pathname: location.pathname, search: rest ? `?${rest}` : "" }, { replace: true });
  }, [onFullPage, userId, location.pathname, location.search, setFocusMode, navigate]);
  const focusOn = focusActive(location.pathname, focusPref);
  // Esc leaves focus mode (unless Esc belongs to an open dialog, menu or popover)
  useEffect(() => {
    if (!focusOn) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]')) return;
      setFocusMode(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusOn, setFocusMode]);
  // mod+. toggles focus mode on Pluto page
  useShortcuts([{ keys: "mod+.", allowInInput: true, enabled: onFullPage, handler: () => setFocusMode(!focusPref) }]);

  const name = settingsQ.data?.settings.name ?? "Pluto";
  const value = useMemo<CopilotValue>(
    () => ({
      name, settings: settingsQ.data, disabled: settingsQ.data ? !settingsQ.data.settings.enabled : false, panelOpen: panelOpen && !onFullPage, openPanel, closePanel, togglePanel, tab, setTab, chat,
      approvals: approvalsQ.data, approvalsLoading: approvalsQ.isLoading, briefingUnread, refreshApprovals, registerEntity, getContext,
      focusMode: focusPref, focusActive: focusOn, setFocusMode, returnTo, contextCarried, dropCarriedContext: () => setContextCarried(false),
    }),
    [name, settingsQ.data, panelOpen, onFullPage, openPanel, closePanel, togglePanel, tab, chat, approvalsQ.data, approvalsQ.isLoading, briefingUnread, refreshApprovals, registerEntity, getContext, focusPref, focusOn, setFocusMode, returnTo, contextCarried],
  );
  return <CopilotContext.Provider value={value}>{children}</CopilotContext.Provider>;
}

export function useCopilot(): CopilotValue {
  const ctx = useContext(CopilotContext);
  if (!ctx) throw new Error("useCopilot must be used within a CopilotProvider");
  return ctx;
}

/** Same as useCopilot but null outside the provider (a screenshot harness, a unit test of a page). */
export function useCopilotOptional(): CopilotValue | null {
  return useContext(CopilotContext);
}

/** A page tells Pluto which record is open (the lead in the modal). Cleared when the page or modal goes away. */
export function useRegisterCopilotEntity(entity: CopilotEntity | null): void {
  const ctx = useContext(CopilotContext);
  const token = useRef(Symbol("copilot-entity"));
  const type = entity?.type;
  const id = entity?.id;
  const register = ctx?.registerEntity;
  useEffect(() => {
    if (!register) return;
    const t = token.current;
    register(t, type && id ? { type, id } : null);
    return () => register(t, null);
  }, [register, type, id]);
}
