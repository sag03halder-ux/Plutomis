/**
 * The consumers of the Business Profile: every AI job that reads it, and the fields each one reads. Mirrors CONSUMERS in
 * api-server/src/lib/business-profile.ts (the Business profile page shows the server's list; the compact cards on the agent setup pages use this one,
 * so they render without waiting for a request). setup-kit.test.ts checks the ids and the labels stay in step.
 */
export type ProfileConsumerId = "content_automation" | "reply_bot" | "booking_bot" | "lead_finding" | "copilot";

export interface ProfileConsumer {
  id: ProfileConsumerId;
  name: string;
  status: "live" | "planned";
  /** one line for the compact card on that agent's own setup page */
  usesLine: string;
  reads: { field: string; label: string }[];
  href: string;
  note?: string;
}

export const PROFILE_HREF = "/settings?tab=business-profile";

export const PROFILE_CONSUMERS: ProfileConsumer[] = [
  {
    id: "content_automation", name: "Content automation", status: "live", href: "/content-automation",
    usesLine: "Keywords, who you want to reach and your voice come from the profile. Saving here updates the profile.",
    reads: [
      { field: "keywords", label: "Keywords" },
      { field: "icp.summary", label: "Who you want to reach" },
      { field: "icp.titles", label: "Job titles" },
      { field: "icp.industries", label: "Industries" },
      { field: "voice", label: "Workspace voice" },
    ],
  },
  {
    id: "reply_bot", name: "Reply bot", status: "live", href: "/bot",
    usesLine: "The sender's voice, how well a lead fits your audience, and what it must never say come from the profile.",
    reads: [
      { field: "voice", label: "The sender's voice (workspace voice as the fallback)" },
      { field: "segments", label: "Audience segments: fit check and the angle to lead with" },
      { field: "red_lines.forbidden_topics", label: "Topics never to discuss" },
      { field: "red_lines.forbidden_claims", label: "Claims never to make" },
      { field: "red_lines.forbidden_words", label: "Words never to use" },
    ],
  },
  {
    id: "booking_bot", name: "Booking bot", status: "live", href: "/calendar?tab=settings",
    usesLine: "Meeting types can be matched to your audience segments, and meetings can be kept for good fits only.",
    reads: [
      { field: "segments", label: "Audience segments (matched to meeting types)" },
      { field: "meetings_good_fit_only", label: "Offer meetings only to good fits" },
    ],
  },
  {
    id: "lead_finding", name: "Lead finding", status: "planned", href: "/lists",
    usesLine: "Not connected yet.",
    reads: [
      { field: "segments", label: "Titles, industries, sizes, regions, exclusions" },
      { field: "keywords", label: "Keywords" },
    ],
    note: "Not connected yet.",
  },
  {
    id: "copilot", name: "Pluto", status: "live", href: "/copilot",
    usesLine: "Pluto reads the whole profile and can propose changes. You approve every change.",
    reads: [{ field: "all", label: "Everything on this page" }],
  },
];

export const consumerById = (id: ProfileConsumerId) => PROFILE_CONSUMERS.find((c) => c.id === id)!;
