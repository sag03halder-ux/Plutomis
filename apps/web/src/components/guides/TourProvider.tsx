import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { tourById, type TourId } from "@/content/guides";
import { useWorkspaceGuideProgress } from "@/hooks/useGuideProgress";
import { tourReducer } from "@/lib/guides/tour";
import { TourOverlay } from "./TourOverlay";

interface TourApi {
  /** Starts a tour, going to its screen first when you are somewhere else. Always the person's own click. */
  start: (id: TourId) => void;
  stop: () => void;
  activeId: string | null;
}

const TourContext = createContext<TourApi | null>(null);

/** The tour controls, or null outside a TourProvider (so a guide page still renders in tests and previews). */
export const useTourOptional = () => useContext(TourContext);

/**
 * Runs the guided tours. A tour is a few spotlight tooltips over the real screen. It only starts from a click ("Show me", "Guide this
 * step"), it never blocks the page, and finishing the last step is remembered so the Guides can show it as done.
 */
export function TourProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { markTourDone } = useWorkspaceGuideProgress();
  const [state, dispatch] = useReducer((s: ReturnType<typeof tourReducer>, a: Parameters<typeof tourReducer>[1]) => tourReducer(s, a, tourById(a.type === "start" ? a.id : s?.id ?? "")), null);
  const returnFocus = useRef<HTMLElement | null>(null);
  /** True once the tour's own screen has been on show, so the step between "start" and "arrived" is not read as "left". */
  const arrived = useRef(false);

  const start = useCallback((id: TourId) => {
    const tour = tourById(id);
    if (!tour) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    arrived.current = window.location.pathname === tour.route;
    dispatch({ type: "start", id });
    if (window.location.pathname !== tour.route) navigate(tour.route);
  }, [navigate]);
  const stop = useCallback(() => dispatch({ type: "close" }), []);

  const tour = state ? tourById(state.id) : undefined;
  // a tour belongs to its screen: leaving it ends it
  useEffect(() => {
    if (!state || !tour) return;
    if (pathname === tour.route) arrived.current = true;
    else if (arrived.current) dispatch({ type: "close" });
  }, [pathname, state, tour]);

  const api = useMemo<TourApi>(() => ({ start, stop, activeId: state?.id ?? null }), [start, stop, state?.id]);
  const showing = !!(state && tour && pathname === tour.route);

  return (
    <TourContext.Provider value={api}>
      {children}
      {showing && tour && state && (
        <TourOverlay
          tour={tour}
          index={state.index}
          onNext={() => {
            if (state.index >= tour.steps.length - 1) markTourDone(tour.id);
            dispatch({ type: "next" });
            if (state.index >= tour.steps.length - 1) returnFocus.current?.focus?.();
          }}
          onBack={() => dispatch({ type: "back" })}
          onClose={() => { dispatch({ type: "close" }); returnFocus.current?.focus?.(); }}
        />
      )}
    </TourContext.Provider>
  );
}
