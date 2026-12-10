"use client";

import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toneBorder, toneSurface } from "@/components/ds/tone";
import { cn } from "@/lib/utils";

/** What a person is told when the LinkedIn account they tried to connect already belongs to a different Plutomis account. Names nobody. */
export const LINKEDIN_CLAIMED_MESSAGE =
  "This LinkedIn account is already connected to a different Plutomis account, so it can't be connected here. If it is yours, sign in to the account you used first, or contact support.";

export const LINKEDIN_CLAIMED_CODE = "linkedin_identity_claimed";

/**
 * The same person already has this LinkedIn account in ANOTHER of their workspaces. Connecting never moves an account, so the connect is
 * refused; moving is done on purpose, in Accounts of the workspace that has it.
 */
export const LINKEDIN_OTHER_WORKSPACE_MESSAGE =
  "This LinkedIn account is already connected in another of your workspaces. To use it here, open that workspace, go to Accounts and move it, or remove it there first.";

export const LINKEDIN_OTHER_WORKSPACE_CODE = "linkedin_in_other_workspace";

/** The words for a refusal code the server sent (the different-user message is the fallback). */
export function connectRefusalMessage(code?: string | null): string {
  return code === LINKEDIN_OTHER_WORKSPACE_CODE ? LINKEDIN_OTHER_WORKSPACE_MESSAGE : LINKEDIN_CLAIMED_MESSAGE;
}

/** The notice on the Accounts page. It stays until the person dismisses it. */
export function ConnectBlockedNotice({ code, onDismiss, className }: { code?: string | null; onDismiss?: () => void; className?: string }) {
  return (
    <section role="alert" aria-label="LinkedIn account could not be connected" className={cn("flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-start sm:justify-between", toneSurface.danger, toneBorder.danger, className)}>
      <div className="flex items-start gap-3">
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-background/70">
          <ShieldAlert className="size-4" />
        </span>
        <div>
          <h2 className="text-base font-semibold">This LinkedIn account could not be connected</h2>
          <p className="mt-0.5 text-sm opacity-90">{connectRefusalMessage(code)}</p>
        </div>
      </div>
      {onDismiss && (
        <Button variant="outline" size="sm" onClick={onDismiss} className="shrink-0 self-start">
          Dismiss
        </Button>
      )}
    </section>
  );
}
