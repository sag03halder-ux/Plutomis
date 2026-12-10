"use client";

/** A small "copy" button for an email address. Says what it copied, and falls back to a message when the browser blocks the clipboard. */
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
      toast.success(`Copied ${value}`);
      setTimeout(() => setDone(false), 1500);
    } catch {
      toast.error("Could not copy. Select the address and copy it by hand.");
    }
  };
  return (
    <Button type="button" variant="ghost" size="icon" className="size-8 max-sm:size-11" onClick={copy} aria-label={`Copy ${label}`}>
      {done ? <Check aria-hidden /> : <Copy aria-hidden />}
    </Button>
  );
}
