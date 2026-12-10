import { PersonAvatar } from "@/components/ds/PersonAvatar";

/** The account's own picture, or its initials (design system PersonAvatar). Never a stock photo. */
export function AccountAvatar({ name, picture, className }: { name: string; picture?: string | null; className?: string }) {
  return <PersonAvatar name={name} src={picture} className={className} />;
}
