"use client";

import { AlignJustifyIcon, Rows3Icon } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { parseDensity, useDensity } from "@/lib/density";

/** Comfortable or compact rows and controls. The choice is kept in this browser and applies to every table. */
export function DensityToggle() {
  const [density, setDensity] = useDensity();
  return (
    <ToggleGroup
      type="single"
      value={density}
      onValueChange={(v) => v && setDensity(parseDensity(v))}
      variant="outline"
      size="sm"
      aria-label="Row density"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <ToggleGroupItem value="comfortable" aria-label="Comfortable rows">
            <Rows3Icon className="size-4" />
          </ToggleGroupItem>
        </TooltipTrigger>
        <TooltipContent>Comfortable</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <ToggleGroupItem value="compact" aria-label="Compact rows">
            <AlignJustifyIcon className="size-4" />
          </ToggleGroupItem>
        </TooltipTrigger>
        <TooltipContent>Compact</TooltipContent>
      </Tooltip>
    </ToggleGroup>
  );
}
