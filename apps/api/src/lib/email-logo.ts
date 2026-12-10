/** The Plutomis mark at the top of platform emails, served by this installation's web app (apps/web/public/plutomis-mark-96.png). */
export const platformLogoUrl = () => `${(process.env.APP_URL || "http://localhost:3000").split(",")[0]!.trim().replace(/\/+$/, "")}/plutomis-mark-96.png`;

export function platformLogoRow(): string {
    return `<tr><td style="padding:0 0 20px;"><img src="${platformLogoUrl()}" width="40" height="40" alt="Plutomis" style="display:block;border:0;outline:none;width:40px;height:40px;"></td></tr>`;
}

/** A white-label organisation (own domain, own name or own colour) is mailed under its own brand: no Plutomis mark. */
export function isPlatformBrandedOrg(org: { app_name?: string | null; primary_color?: string | null; custom_domain?: string | null }): boolean {
    const name = (org.app_name ?? "").trim();
    const color = (org.primary_color ?? "").trim().toLowerCase();
    return !org.custom_domain && (!name || name === "Plutomis") && (!color || color === "#6366f1");
}
