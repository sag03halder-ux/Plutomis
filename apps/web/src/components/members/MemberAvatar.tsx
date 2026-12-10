import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { memberInitials } from "@/lib/members";
import type { WorkspaceMember } from "@/lib/api/workspace-members-api";
import { cn } from "@/lib/utils";

export function MemberAvatar({ member, className }: { member: Pick<WorkspaceMember, "name" | "avatar_url">; className?: string }) {
  return (
    <Avatar className={cn("size-6", className)}>
      {member.avatar_url && <AvatarImage src={member.avatar_url} alt="" />}
      <AvatarFallback className="text-[10px]">{memberInitials(member.name)}</AvatarFallback>
    </Avatar>
  );
}
