import { Library, Loader2 } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { addInvestorTemplates, addInvestorTemplatesSummary } from "@/lib/funding-raise";

/** Adds the investor messages to the Message library when a person clicks, and brings an earlier default that was never edited up to date (an edited one is never touched). They are ordinary templates, editable, and nothing is sent. */
export function AddInvestorTemplatesButton({ variant = "outline", size, className, onAdded, label = "Add investor messages to Message library" }: { variant?: "outline" | "default" | "secondary"; size?: "sm" | "default"; className?: string; onAdded?: () => void; label?: string }) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: () => addInvestorTemplates(workspaceId ?? ""),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["message-library", workspaceId] });
      const { title, description } = addInvestorTemplatesSummary(r);
      toast.success(title, { description });
      onAdded?.();
    },
    onError: (e: Error) => toast.error("Could not add the messages", { description: e.message }),
  });
  return (
    <Button type="button" variant={variant} size={size} className={className} disabled={add.isPending || !workspaceId} onClick={() => add.mutate()} aria-label="Add investor messages to Message library">
      {add.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Library aria-hidden />} {label}
    </Button>
  );
}
