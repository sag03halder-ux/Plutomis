import {
  BotMessageSquareIcon,
  BrainIcon,
  CalendarDaysIcon,
  InboxIcon,
  LinkedinIcon,
  ListChecksIcon,
  MailIcon,
  PenLineIcon,
  RocketIcon,
  ShieldCheckIcon,
  SparklesIcon,
  UsersIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import type { GuideIconName } from "@/content/guides/types";

export const GUIDE_ICONS: Record<GuideIconName, LucideIcon> = {
  sparkles: SparklesIcon,
  linkedin: LinkedinIcon,
  mail: MailIcon,
  list: ListChecksIcon,
  pen: PenLineIcon,
  rocket: RocketIcon,
  inbox: InboxIcon,
  calendar: CalendarDaysIcon,
  bot: BotMessageSquareIcon,
  brain: BrainIcon,
  shield: ShieldCheckIcon,
  users: UsersIcon,
  wrench: WrenchIcon,
};
