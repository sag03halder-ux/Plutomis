import type { CSSProperties } from "react";
import type { PageAccent } from "@/lib/api/booking-api";

/**
 * The accent of a booking page is one of the app's own colour tokens (see index.css), never a free colour. Choosing one re-points the
 * page's `--primary` (and `--ring`) at that token inside the page only. Text on the coloured parts uses a dark foreground where the
 * token is too light for white text.
 */
export const ACCENTS: { value: PageAccent; label: string; token: string; foreground: string }[] = [
  { value: "primary", label: "Blue", token: "--primary", foreground: "--primary-foreground" },
  { value: "green", label: "Green", token: "--status-green", foreground: "" },
  { value: "amber", label: "Amber", token: "--status-amber", foreground: "" },
  { value: "slate", label: "Slate", token: "--status-slate", foreground: "" },
];

const DARK_TEXT = "0 0% 9%";

export function accentStyle(accent: string | null | undefined): CSSProperties {
  const a = ACCENTS.find((x) => x.value === accent);
  if (!a || a.value === "primary") return {};
  return { ["--primary" as string]: `var(${a.token})`, ["--ring" as string]: `var(${a.token})`, ["--primary-foreground" as string]: DARK_TEXT } as CSSProperties;
}

/** The swatch colour shown in the settings picker. */
export const accentSwatch = (accent: PageAccent) => `hsl(var(${ACCENTS.find((a) => a.value === accent)?.token ?? "--primary"}))`;
