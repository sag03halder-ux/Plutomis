import type { ActivityItem } from "@/lib/api/tasks-api";
import { describeActivity } from "@/lib/tasks";
import { timeAgo } from "@/components/tasks/TaskComments";

export function TaskActivity({ items }: { items: ActivityItem[] }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">No activity yet.</p>;
  return (
    <ol className="space-y-3 border-l pl-4">
      {items.map((item) => (
        <li key={item.id} className="relative text-sm">
          <span className="absolute -left-[21px] top-1.5 size-2 rounded-full bg-border" aria-hidden />
          <span className="font-medium">{item.actor?.name || "Someone"}</span> <span className="text-muted-foreground">{describeActivity(item)}</span>
          <span className="ml-2 text-xs text-muted-foreground">{timeAgo(item.occurred_at)}</span>
        </li>
      ))}
    </ol>
  );
}
