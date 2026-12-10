/*
  Which logo an organisation's chrome shows. Pure, so it is tested on its own.

  - "custom":  the organisation set a logo. Always wins.
  - "default": nothing custom is set, so the Plutomis mark.
  - "letter":  a white-label organisation (its own domain, favicon or colours) that did not set a logo. The platform's
               mark must never appear on its pages, so it keeps the coloured letter tile.
*/
import { isWhiteLabel } from "@/components/auth/brand-panel";

export type LogoKind = "custom" | "default" | "letter";

/** The primary colour every organisation without its own colours has (the server's default brand). */
export const DEFAULT_PRIMARY_COLOR = "#6366f1";

interface LogoBrand {
  logo_id: string | null;
  auth_logo_id?: string | null;
  favicon_id?: string | null;
  primary_color?: string | null;
  custom_domain: string | null;
}

export function logoKind(brand: LogoBrand, hostname: string, opts: { auth?: boolean } = {}): LogoKind {
  const own = opts.auth ? brand.auth_logo_id || brand.logo_id : brand.logo_id;
  if (own) return "custom";
  const customised =
    isWhiteLabel(brand, hostname) ||
    !!brand.favicon_id ||
    (!!brand.primary_color && brand.primary_color.toLowerCase() !== DEFAULT_PRIMARY_COLOR);
  return customised ? "letter" : "default";
}
