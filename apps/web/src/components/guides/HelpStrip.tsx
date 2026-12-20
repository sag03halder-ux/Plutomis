import { useEffect, useState } from "react";
import { MessageCircleIcon, SparklesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCopilotOptional } from "@/components/copilot/CopilotProvider";

interface TawkApi { maximize?: () => void }
const tawk = (): TawkApi | undefined => (window as unknown as { Tawk_API?: TawkApi }).Tawk_API;

/** Is the support chat widget (loaded by the app shell) ready to open? It loads late, so this looks for a few seconds. */
function useSupportChat(): (() => void) | null {
  const [open, setOpen] = useState<(() => void) | null>(null);
  useEffect(() => {
    let tries = 0;
    const look = () => {
      const t = tawk();
      if (t && typeof t.maximize === "function") { setOpen(() => () => tawk()?.maximize?.()); return true; }
      return ++tries > 12;
    };
    if (look()) return;
    const id = window.setInterval(() => { if (look()) window.clearInterval(id); }, 1000);
    return () => window.clearInterval(id);
  }, []);
  return open;
}

/** "Need help now?": ask Pluto, or open the support chat the app already has (shown only when it is there). */
export function HelpStrip() {
  const copilot = useCopilotOptional();
  const chat = useSupportChat();
  const canAsk = !!copilot && !copilot.disabled;
  if (!canAsk && !chat) return null;
  return (
    <section aria-labelledby="help-title" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/30 px-4 py-3.5 md:px-6">
      <div className="min-w-0">
        <h2 id="help-title" className="text-sm font-semibold">Need help now?</h2>
        <p className="text-sm text-muted-foreground">Ask in plain words, or talk to a person.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {canAsk && <Button type="button" variant="outline" onClick={() => copilot!.openPanel("chat")}><SparklesIcon /> Ask {copilot!.name}</Button>}
        {chat && <Button type="button" variant="outline" onClick={chat}><MessageCircleIcon /> Chat with support</Button>}
      </div>
    </section>
  );
}
