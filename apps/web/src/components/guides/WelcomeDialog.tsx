import { Link, useLocation } from "react-router-dom";
import { ArrowRightIcon, BookOpenIcon, LinkedinIcon, ListChecksIcon, SparklesIcon, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { usePathSignals } from "@/hooks/useGuidePath";
import { usePersonGuideProgress } from "@/hooks/useGuideProgress";
import type { PathSignals } from "@/lib/guides/path";

export interface WelcomeChoice {
  id: "linkedin" | "people" | "copilot";
  title: string;
  text: string;
  icon: LucideIcon;
  /** The screen it opens. `?guide=` shows the small "Guide this step" helper there. */
  to: string;
}

export const WELCOME_CHOICES: WelcomeChoice[] = [
  { id: "linkedin", title: "Connect LinkedIn", text: "The account your messages go out from.", icon: LinkedinIcon, to: "/accounts?guide=accounts" },
  { id: "people", title: "Import people", text: "Build a list of the people you want to reach.", icon: ListChecksIcon, to: "/lists?guide=lists" },
  { id: "copilot", title: "Meet Pluto", text: "Ask in plain words. It prepares, you approve.", icon: SparklesIcon, to: "/copilot?guide=copilot" },
];

/**
 * Is this a brand new workspace? Only when the app could read both the LinkedIn accounts and the campaigns and found none of either. If
 * either could not be read the answer is "do not know", and the welcome stays away: it is never shown on a guess.
 */
export function isFirstRun(s: PathSignals): boolean {
  return !!s.linkedin && !!s.campaigns && s.linkedin.total === 0 && s.campaigns.total === 0;
}

/** The pure dialog: three ways in, and a quiet way out. */
export function WelcomeView({ open, onDismiss }: { open: boolean; onDismiss: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onDismiss(); }}>
      <DialogContent className="max-w-xl gap-5 p-5 sm:p-7" data-testid="welcome-dialog">
        <DialogHeader className="space-y-2 text-left">
          <p className="text-xs font-medium uppercase tracking-wide text-primary">Welcome to Plutomis</p>
          <DialogTitle className="text-2xl font-semibold tracking-tight">What do you want to do first?</DialogTitle>
          <DialogDescription className="text-sm leading-relaxed">
            Pick a place to start. Each one opens the real screen with a small guide you can use or ignore. Nothing is sent or connected until you decide.
          </DialogDescription>
        </DialogHeader>
        <ul className="grid gap-2.5">
          {WELCOME_CHOICES.map((c) => (
            <li key={c.id}>
              <Link
                to={c.to}
                onClick={onDismiss}
                className="group flex items-center gap-3.5 rounded-xl border bg-card p-3.5 transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><c.icon className="size-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{c.title}</span>
                  <span className="block text-sm text-muted-foreground">{c.text}</span>
                </span>
                <ArrowRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </Link>
            </li>
          ))}
        </ul>
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">You will see this once. The Guides are always in the sidebar.</p>
          <div className="flex items-center gap-2">
            <Button asChild variant="ghost" size="sm" onClick={onDismiss}>
              <Link to="/guides"><BookOpenIcon /> Open the Guides</Link>
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={onDismiss}>Not now</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Gate() {
  const { signals } = usePathSignals();
  const { markWelcomeSeen } = usePersonGuideProgress();
  const show = isFirstRun(signals);
  // closing it any way (choice, Not now, Escape, the X) counts as seen, so it never comes back
  return <WelcomeView open={show} onDismiss={markWelcomeSeen} />;
}

/**
 * Mounted once in the app shell. It does nothing (and asks for nothing) unless the person is on Today, has not seen the welcome, and the
 * workspace is brand new. The checks run in a child, so every other page and every returning person pays nothing.
 */
export function WelcomeDialog() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const { progress } = usePersonGuideProgress();
  if (!user || pathname !== "/" || progress.welcomeSeen) return null;
  return <Gate />;
}
