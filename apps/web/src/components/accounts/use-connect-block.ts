"use client";

import { useCallback, useEffect, useState } from "react";
import { accountsApi } from "@/lib/api/accounts-api";

const POLL_MS = 3000;
const POLL_FOR_MS = 30_000;

/**
 * Whether the last LinkedIn connect of this person was refused (the account belongs to a different Plutomis account, or is already in another workspace of theirs; `code` says which).
 * Read once when the page opens. Right after coming back from LinkedIn (`justConnected`) the refusal can still be on its way (it is
 * decided by a notice from Unipile that no page waits for), so it is asked again every few seconds for half a minute.
 * Reads only: dismissing is the person's click.
 */
export function useConnectBlock(justConnected: boolean) {
  const [blocked, setBlocked] = useState(false);
  const [code, setCode] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    const look = async () => {
      let found = false;
      let foundCode: string | null = null;
      try {
        const res = await accountsApi.getLinkedInConnectResult();
        found = !!res?.data?.blocked;
        foundCode = res?.data?.blocked?.code ?? null;
      } catch {
        found = false; // a failed look must never break the page
      }
      if (!live) return;
      if (found) {
        setCode(foundCode);
        setBlocked(true);
      }
      else if (justConnected && Date.now() - started < POLL_FOR_MS) timer = setTimeout(look, POLL_MS);
    };
    void look();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [justConnected]);

  const dismiss = useCallback(() => {
    setBlocked(false);
    void accountsApi.dismissLinkedInConnectResult?.();
  }, []);

  return { blocked, code, dismiss };
}
