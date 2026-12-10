"use client";

import { Link } from "react-router-dom";
import { useHasDeck } from "@/components/raise/deck-hooks";
import { DECK_MISSING_MESSAGE, RAISE_PROFILE_PATH, usesDeckLink } from "@/lib/template-variables";

/**
 * The warning under a message editor when the text uses the pitch deck link and the workspace has no deck. Same look as the unknown variable warning of the
 * editor. It asks the server only when the text uses the variable, and shows nothing while that is not known or when a deck exists.
 */
export function DeckLinkNotice({ texts }: { texts: Array<string | null | undefined> }) {
  // the query lives in the inner component, so an editor that never uses the variable needs no query client at all
  return texts.some((t) => usesDeckLink(t)) ? <Notice /> : null;
}

function Notice() {
  const hasDeck = useHasDeck(true);
  if (hasDeck !== false) return null;
  return (
    <div role="alert" data-testid="deck-link-warning" className="border-t bg-warning-bg px-3 py-2 text-xs leading-5 text-warning-fg">
      {DECK_MISSING_MESSAGE}{" "}
      <Link to={RAISE_PROFILE_PATH} className="font-medium underline underline-offset-2">Upload your deck on the Raise profile</Link>
    </div>
  );
}
