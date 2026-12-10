import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

/** "Gita Das" -> "GD". One word gives one letter; nothing gives "?". */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const letters = words.length === 1 ? words[0]!.slice(0, 1) : words[0]!.slice(0, 1) + words[words.length - 1]!.slice(0, 1);
  return letters.toUpperCase();
}

/**
 * A person or an account: their own picture when there is one, otherwise initials on a neutral tile. Never a stock photo
 * (a made up face next to a real name reads as a real person).
 */
export function PersonAvatar({ name, src, className }: { name?: string | null; src?: string | null; className?: string }) {
  return (
    <Avatar className={cn("size-8", className)}>
      {src ? <AvatarImage src={src} alt="" /> : null}
      <AvatarFallback className="bg-muted text-xs font-medium text-muted-foreground">{initialsOf(name)}</AvatarFallback>
    </Avatar>
  );
}
