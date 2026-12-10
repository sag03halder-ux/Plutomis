"use client";

/** "Show me": a button that opens the right screen with the draft loaded and what changed highlighted. The server only returns the link; the person presses it. */

import { useNavigate } from "react-router-dom";
import { ArrowRight, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCopilotOptional } from "./CopilotProvider";

export function OpenScreenCard({ data }: { data: { href: string; label: string; highlight: string[] } }) {
  const navigate = useNavigate();
  const copilot = useCopilotOptional();
  const ok = data.href.startsWith("/") && !data.href.startsWith("//");
  if (!ok) return null;
  return (
    <div className="flex items-center justify-between gap-3 overflow-hidden rounded-xl border bg-card px-4 py-3" data-testid="open-screen-card">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{data.label}</p>
        <p className="text-xs text-muted-foreground">{data.highlight.length ? `Opens with ${data.highlight.map((h) => h.replace(/_/g, " ")).join(", ")} highlighted` : "Opens in the app"}</p>
      </div>
      <Button size="sm" onClick={() => { navigate(data.href); copilot?.closePanel?.(); }}>
        Take me there <ArrowRight />
      </Button>
      <span className="sr-only"><ExternalLink /></span>
    </div>
  );
}
