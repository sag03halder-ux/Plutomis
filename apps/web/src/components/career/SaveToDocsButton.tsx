import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { BookOpenIcon } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { careerApi, type AiKind } from "@/lib/api/career-api";
import { failureOf } from "./career-hooks";

/**
 * Keeps the latest draft of one kind as a PRIVATE doc on the Docs page (for a letter, the text as the person edited it). The toast links to the doc.
 */
export function SaveToDocsButton({ appId, kind, text, disabled }: { appId: string; kind: AiKind; text?: string | null; disabled?: boolean }) {
  const navigate = useNavigate();
  const [savedId, setSavedId] = useState<string | null>(null);
  const save = useMutation({ mutationFn: () => careerApi.saveToDocs(appId, kind, text ?? null) });
  const run = () =>
    save.mutate(undefined, {
      onSuccess: (r) => {
        setSavedId(r.doc_id);
        toast.success("Saved to Docs. Only you can see it.", { action: { label: "Open", onClick: () => navigate(`/docs/${r.doc_id}`) } });
      },
      onError: (err) => toast.error(failureOf(err).message),
    });
  return (
    <Button type="button" variant="outline" size="sm" onClick={run} disabled={disabled || save.isPending} className="gap-1.5 max-sm:h-11" aria-label={savedId ? "Save to Docs again" : "Save to Docs"}>
      <BookOpenIcon className="size-3.5" aria-hidden /> {save.isPending ? "Saving..." : savedId ? "Saved to Docs" : "Save to Docs"}
    </Button>
  );
}
