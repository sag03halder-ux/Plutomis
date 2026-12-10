import { useState } from "react";
import { Loader2, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { leadsApi } from "@/lib/api/leads-api";
import type { IcpSuggestion } from "@/lib/icpForm";

interface IcpSuggestProps {
  workspaceId: string | null | undefined;
  onSuggestion: (suggestion: IcpSuggestion) => void;
}

/** "Tell us what you sell and we suggest the rest": fills the ICP form so a user does not start from a blank page. */
export default function IcpSuggest({ workspaceId, onSuggestion }: IcpSuggestProps) {
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);

  const suggest = async () => {
    if (!workspaceId) return;
    setBusy(true);
    const { data, error } = await leadsApi.suggestIcp(description, workspaceId);
    setBusy(false);
    if (error) {
      toast.error("No suggestion", { description: error.message });
      return;
    }
    const s = (data ?? {}) as IcpSuggestion;
    if (!Object.keys(s).length) {
      toast.info("No suggestion this time. Try describing what you sell in a bit more detail");
      return;
    }
    onSuggestion(s);
    toast.success("Filled in below. Check it and change anything you like");
  };

  const short = description.trim().length < 10;
  return (
    <div className="flex gap-3 rounded-xl border border-primary/20 bg-primary/5 p-4">
      <span aria-hidden className="hidden size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary sm:flex">
        <Wand2 className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <Label htmlFor="icp-describe" className="text-sm font-medium">Not sure what to enter? Describe what you sell</Label>
        <Textarea id="icp-describe" value={description} onChange={(e) => setDescription(e.target.value.slice(0, 1000))} rows={2} placeholder="We sell a scheduling tool for small clinics" className="bg-background" />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button type="button" variant="outline" size="sm" onClick={suggest} disabled={busy || short} className="bg-background max-sm:h-11">
            {busy ? <><Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />Thinking...</> : <><Wand2 aria-hidden />Suggest an ideal customer</>}
          </Button>
          {short && <span className="text-xs text-muted-foreground">Write at least 10 characters.</span>}
        </div>
      </div>
    </div>
  );
}
