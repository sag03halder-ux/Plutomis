import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { JobFilters } from "@/lib/api/career-api";
import { WORK_MODE_LABEL } from "./career-format";
import { useCreateSearch } from "./career-hooks";
import { CareerNotice } from "./CareerStates";

/** A short name for a search: "Product designer, Remote, Berlin". */
export function suggestName(f: JobFilters): string {
  const parts = [f.keywords.trim(), ...(f.work_modes ?? []).map((m) => WORK_MODE_LABEL[m]), ...(f.locations ?? []).map((l) => l.label)];
  return parts.filter(Boolean).join(", ").slice(0, 120);
}

/** Save the current filters, with the daily alert off unless the person turns it on. */
export function SaveSearchDialog({ filters, open, onOpenChange }: { filters: JobFilters; open: boolean; onOpenChange: (o: boolean) => void }) {
  const create = useCreateSearch();
  const [name, setName] = useState("");
  const [alert, setAlert] = useState(false);
  useEffect(() => {
    if (open) {
      setName(suggestName(filters));
      setAlert(false);
      create.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await create.mutateAsync({ name: name.trim() || null, filters, alert_enabled: alert });
      toast.success(alert ? "Search saved. The daily alert is on." : "Search saved");
      onOpenChange(false);
    } catch {
      /* shown below */
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Save this search</DialogTitle>
          <DialogDescription>Run it again in one click from Saved searches.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="ss-name">Name</Label>
            <Input id="ss-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} className="max-sm:h-11" />
          </div>
          <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <div className="space-y-0.5">
              <Label htmlFor="ss-alert">Daily alert</Label>
              <p className="text-xs text-muted-foreground">Checks once a day for jobs posted in the last 24 hours and tells you in the bell. Uses one LinkedIn lookup a day.</p>
            </div>
            <Switch id="ss-alert" checked={alert} onCheckedChange={setAlert} />
          </div>
          <CareerNotice error={create.error} />
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} className="max-sm:h-11">Cancel</Button>
            <Button type="submit" disabled={create.isPending} className="max-sm:h-11">{create.isPending ? "Saving..." : "Save search"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
