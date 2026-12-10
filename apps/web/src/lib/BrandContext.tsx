/**
 * BrandContext — Phase 2: brand-aware chrome.
 *
 * Reads /api/v1/brand and exposes the org's brand config to all children.
 * Replaces hardcoded "Linked Auto" strings in the sidebar, login page, etc.
 */

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { API_URL } from "./auth-api";
import { useAuth } from "@/contexts/AuthContext";
import { buildAssetUrl } from "./brand-api";

export interface BrandConfig {
  id: string;
  app_name: string | null;
  logo_id: string | null;
  favicon_id: string | null;
  primary_color: string;
  accent_color: string;
  auth_logo_id: string | null;
  auth_abstract_id: string | null;
  terms_url: string | null;
  privacy_url: string | null;
  custom_domain: string | null;
  domain_ssl_status: string;
}

const FALLBACK_BRAND: BrandConfig = {
  id: "default",
  // app_name is "Welcome to" — used only if both the server-side inject
  // and the client-side /api/v1/brand fetch fail. The real brand always
  // comes from the server-side inject on the initial HTML.
  app_name: "Welcome to",
  logo_id: null,
  favicon_id: null,
  primary_color: "#6366f1",
  accent_color: "#8b5cf6",
  auth_logo_id: null,
  auth_abstract_id: null,
  terms_url: null,
  privacy_url: null,
  custom_domain: null,
  domain_ssl_status: "none",
};

interface BrandContextValue {
  brand: BrandConfig;
  loading: boolean;
  /** True once the first /api/v1/brand response has resolved (real or fallback). */
  ready: boolean;
  refresh: (force?: boolean) => Promise<void>;
}

const BrandContext = createContext<BrandContextValue>({
  brand: FALLBACK_BRAND,
  loading: true,
  ready: false,
  refresh: async () => {},
});

function unhideRoot() {
  if (typeof document === "undefined") return;
  const spinner = document.getElementById("brand-boot-spinner");
  const root = document.getElementById("root");
  if (root) root.removeAttribute("hidden");
  if (spinner) {
    spinner.setAttribute("hidden", "");
    setTimeout(() => spinner.remove(), 250);
  }
}

export function BrandProvider({ children }: { children: ReactNode }) {
  const [brand, setBrand] = useState<BrandConfig>(FALLBACK_BRAND);
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);

  // A refresh asked for while one is already on its way joins it: the first fetch and the "who is looking" refresh that follows
  // it a moment later used to be two identical requests on every page load (both carry the same cookie).
  const inflight = useRef<Promise<void> | null>(null);
  const refresh = useMemo(
    () => (force = true): Promise<void> => {
      if (inflight.current) return inflight.current;
      const run = (async () => {
      setLoading(true);
      try {
        const res = await fetch(`${API_URL}/api/v1/brand`, {
          credentials: "include",
        });
        const body = await res.json();
        if (body?.success && body.data) {
          const incoming = { ...FALLBACK_BRAND, ...body.data };
          // The generic "default" brand must not replace a real one that is already showing (a white-label
          // domain whose brand was injected by the server) unless this refresh was asked for explicitly.
          setBrand((prev) => (!force && body.data.id === "default" && prev.id !== FALLBACK_BRAND.id ? prev : incoming));
        }
      } catch {
        // keep fallback
      } finally {
        setLoading(false);
        setReady(true);
        unhideRoot();
      }
      })().finally(() => {
        inflight.current = null;
      });
      inflight.current = run;
      return run;
    },
    [],
  );

  useEffect(() => {
    refresh(false);
  }, [refresh]);

  // The brand depends on who is looking: it used to be fetched once, before login, so after signing in the
  // sidebar and tab title kept the logged-out "Welcome to" brand until a hard reload, and after logout the
  // previous organisation's brand stayed on the login page.
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const firstUserRender = useRef(true);
  useEffect(() => {
    if (firstUserRender.current) {
      firstUserRender.current = false;
      return;
    }
    refresh(true);
  }, [userId, refresh]);

  // Settings dispatches a "focus" event after saving branding; refetching on real window focus (at most every
  // 30s) also picks up a change made in another tab.
  useEffect(() => {
    let last = 0;
    const onFocus = () => {
      const now = Date.now();
      if (now - last < 30_000) return;
      last = now;
      refresh(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  // Inject brand colors into CSS variables + update favicon/title so the
  // rest of the app reacts to brand changes.
  // Brand is now in initial HTML from the server — this effect only updates
  // if the user navigates or the server-side cache was stale.
  useEffect(() => {
    if (typeof document === "undefined") return;

    const root = document.documentElement;
    if (brand.primary_color) root.style.setProperty("--brand-primary", brand.primary_color);
    if (brand.accent_color) root.style.setProperty("--brand-accent", brand.accent_color);

    // Inside the app shell the page title (components/ds/page-title.tsx) owns document.title.
    if (brand.app_name && !root.dataset.pageTitle) {
      document.title = brand.app_name;
    }

    if (brand.favicon_id) {
      const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
        ?? Object.assign(document.createElement("link"), { rel: "icon" });
      link.rel = "icon";
      link.href = buildAssetUrl(brand.favicon_id);
      if (!link.parentNode) document.head.appendChild(link);
    }
  }, [brand]);

  return (
    <BrandContext.Provider value={{ brand, loading, ready, refresh }}>
      {children}
    </BrandContext.Provider>
  );
}

export function useBrand(): BrandContextValue {
  return useContext(BrandContext);
}

export function useAppName(): string {
  return useContext(BrandContext).brand.app_name || "Welcome to";
}
