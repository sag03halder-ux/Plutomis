/**
 * Classifies a LinkedIn account from Unipile's `GET /api/v1/accounts/{id}` payload.
 *
 * Unipile reports paid seats on `connection_params.im`:
 *
 *   premiumFeatures: ["sales_navigator"]   // or "recruiter", "premium"
 *   premiumId: "ACwAA…"
 *   premiumContractId: "2015361994"
 *
 * An older payload shape exposed `premium: true` at the top level plus a seat
 * object (`im.sales_navigator` / `im.recruiter` with `owner_seat_id` and
 * `contract_id`). Both are read here so every caller classifies the same way.
 */

export type LinkedInAccountType = "classic" | "sales_navigator" | "recruiter";

export interface LinkedInAccountClassification {
    /** Single value stored in linkedin_accounts.linkedin_account_type. Recruiter wins over Sales Navigator. */
    accountType: LinkedInAccountType;
    isPremium: boolean;
    /** Seats are independent: an account can hold both, which `accountType` cannot express. */
    hasSalesNavigator: boolean;
    hasRecruiter: boolean;
}

function hasSeat(seat: any): boolean {
    return Boolean(
        seat && typeof seat === "object" && !seat.error && seat.owner_seat_id && seat.contract_id,
    );
}

export function classifyLinkedInAccount(accountDetails: any): LinkedInAccountClassification {
    const im = accountDetails?.connection_params?.im;
    const features: string[] = Array.isArray(im?.premiumFeatures)
        ? im.premiumFeatures.map((feature: unknown) => String(feature).toLowerCase())
        : [];

    const hasRecruiter = features.includes("recruiter") || hasSeat(im?.recruiter);
    const hasSalesNavigator = features.includes("sales_navigator") || hasSeat(im?.sales_navigator);

    // Recruiter is checked first, matching the order the callers used before this helper existed.
    let accountType: LinkedInAccountType = "classic";
    if (hasRecruiter) {
        accountType = "recruiter";
    } else if (hasSalesNavigator) {
        accountType = "sales_navigator";
    }

    const isPremium =
        accountType !== "classic" ||
        accountDetails?.premium === true ||
        features.length > 0 ||
        im?.premiumId != null;

    return { accountType, isPremium, hasSalesNavigator, hasRecruiter };
}
