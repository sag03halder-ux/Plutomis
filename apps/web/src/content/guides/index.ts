import { welcome } from "./welcome";
import { connectLinkedin } from "./connect-linkedin";
import { connectEmail } from "./connect-email";
import { buildFirstList } from "./build-first-list";
import { writeMessages } from "./write-messages";
import { launchFirstCampaign } from "./launch-first-campaign";
import { handleReplies } from "./handle-replies";
import { meetingsAndBooking } from "./meetings-and-booking";
import { meetCopilot } from "./meet-copilot";
import { teachItAboutYourCompany } from "./teach-it-about-your-company";
import { keepAccountSafe } from "./keep-account-safe";
import { yourTeam } from "./your-team";
import { troubleshooting } from "./troubleshooting";
import type { Guide, GuideTopic } from "./types";

export * from "./types";
export { PATH_STEPS, type PathStepDef } from "./path";
export { TOURS, tourById, type TourDef, type TourStep } from "./tours";
export { CONTEXTUAL_GUIDES, SETTINGS_TAB_GUIDES } from "./contextual";

/** Reading order. The previous and next links on a guide page follow it. */
export const GUIDES: Guide[] = [
  welcome,
  connectLinkedin,
  connectEmail,
  buildFirstList,
  writeMessages,
  launchFirstCampaign,
  handleReplies,
  meetingsAndBooking,
  meetCopilot,
  teachItAboutYourCompany,
  keepAccountSafe,
  yourTeam,
  troubleshooting,
];

export const guideBySlug = (slug: string | undefined | null): Guide | undefined => GUIDES.find((g) => g.slug === slug);

export const guidesByTopic = (topic: GuideTopic): Guide[] => GUIDES.filter((g) => g.topic === topic);

export function neighbours(slug: string): { prev: Guide | null; next: Guide | null } {
  const i = GUIDES.findIndex((g) => g.slug === slug);
  if (i === -1) return { prev: null, next: null };
  return { prev: GUIDES[i - 1] ?? null, next: GUIDES[i + 1] ?? null };
}
