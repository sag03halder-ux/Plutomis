"use client";

import { createContext, lazy, Suspense, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useShortcuts } from "@/lib/shortcuts";

// The dialogs load the first time they are opened; the listeners below do not.
const CommandMenu = lazy(() => import("./CommandMenu"));
const ShortcutsHelp = lazy(() => import("./ShortcutsHelp"));

interface CommandMenuContextValue {
  openCommandMenu: () => void;
  openShortcutsHelp: () => void;
}

const CommandMenuContext = createContext<CommandMenuContextValue | undefined>(undefined);

/** Mounts the Cmd/Ctrl+K command menu, the "?" help dialog and the app's global shortcuts. */
export function CommandMenuProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  // Keep a dialog mounted after its first open so it can animate closed.
  const [menuLoaded, setMenuLoaded] = useState(false);
  const [helpLoaded, setHelpLoaded] = useState(false);

  const openCommandMenu = useCallback(() => {
    setMenuLoaded(true);
    setHelpOpen(false);
    setMenuOpen(true);
  }, []);
  const openShortcutsHelp = useCallback(() => {
    setHelpLoaded(true);
    setMenuOpen(false);
    setHelpOpen(true);
  }, []);

  useShortcuts([
    {
      keys: "mod+k",
      allowInInput: true,
      handler: () => (menuOpen ? setMenuOpen(false) : openCommandMenu()),
    },
    { keys: "?", handler: openShortcutsHelp },
    { keys: "g d", handler: () => navigate("/") },
    { keys: "g c", handler: () => navigate("/campaigns") },
    { keys: "g l", handler: () => navigate("/lists") },
    { keys: "g i", handler: () => navigate("/inbox") },
    { keys: "g p", handler: () => navigate("/posts") },
    { keys: "g f", handler: () => navigate("/files") },
    { keys: "g t", handler: () => navigate("/tasks") },
    { keys: "g m", handler: () => navigate("/messages") },
    { keys: "g o", handler: () => navigate("/docs") },
    { keys: "g r", handler: () => navigate("/crm") },
    { keys: "g v", handler: () => navigate("/canvas") },
    { keys: "g k", handler: () => navigate("/calendar") },
    { keys: "g n", handler: () => navigate("/meeting-notes") },
    { keys: "g a", handler: () => navigate("/accounts") },
    { keys: "g e", handler: () => navigate("/feed-automation") },
    { keys: "g s", handler: () => navigate("/settings") },
    { keys: "g h", handler: () => navigate("/guides") },
  ]);

  const value = useMemo(() => ({ openCommandMenu, openShortcutsHelp }), [openCommandMenu, openShortcutsHelp]);

  return (
    <CommandMenuContext.Provider value={value}>
      {children}
      <Suspense fallback={null}>
        {menuLoaded && <CommandMenu open={menuOpen} onOpenChange={setMenuOpen} onShowShortcuts={openShortcutsHelp} />}
        {helpLoaded && <ShortcutsHelp open={helpOpen} onOpenChange={setHelpOpen} />}
      </Suspense>
    </CommandMenuContext.Provider>
  );
}

export function useCommandMenu(): CommandMenuContextValue {
  const ctx = useContext(CommandMenuContext);
  if (!ctx) throw new Error("useCommandMenu must be used within a CommandMenuProvider");
  return ctx;
}

