import { Link } from "react-router-dom";
import { PictureOrFallback } from "@/components/ds/PictureOrFallback";
import { LockIcon } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { initialsFor } from "./targeting-model";
import { cn } from "@/lib/utils";

export interface PickerAccount {
  id: string;
  name?: string;
  profile_picture_url?: string;
  profilePicture?: string;
}

function AccountFace({ account }: { account: PickerAccount }) {
  const name = account.name || "Unnamed Account";
  const pic = account.profile_picture_url || account.profilePicture;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <PictureOrFallback
        src={pic}
        className="size-5 shrink-0 rounded-full object-cover"
        fallback={
          <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground">
            {initialsFor(name)}
          </span>
        }
      />
      <span className="truncate">{name}</span>
    </span>
  );
}

/**
 * The LinkedIn account a search runs from. Same select every screen uses; says what to do when no account is connected
 * and shows a locked state when the sheet's account can no longer change.
 */
export function AccountPicker({
  account,
  accounts,
  onChange,
  label = "Search account",
  help = "Searches and imports run from this LinkedIn account.",
  pickHint = "Pick an account to search.",
  locked = false,
  id = "targeting-account",
  className,
}: {
  account?: { id?: string; name?: string } | null;
  accounts: PickerAccount[];
  onChange?: (id: string) => void;
  label?: string;
  help?: string;
  /** Said when no account is chosen yet. */
  pickHint?: string;
  locked?: boolean;
  id?: string;
  className?: string;
}) {
  const none = accounts.length === 0;
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={id} className="text-sm font-medium">
        {label}
      </Label>
      <Select value={account?.id || ""} onValueChange={(v) => onChange?.(v)} disabled={locked}>
        <SelectTrigger id={id} className="h-10 w-full max-sm:h-11" aria-label={label}>
          <SelectValue placeholder="Select a LinkedIn account" />
        </SelectTrigger>
        <SelectContent>
          {none ? (
            <SelectItem value="no-accounts" disabled>
              No accounts available
            </SelectItem>
          ) : (
            accounts.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                <AccountFace account={a} />
              </SelectItem>
            ))
          )}
        </SelectContent>
      </Select>
      {locked ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <LockIcon aria-hidden className="size-3" /> Locked. This list always uses the account it started with.
        </p>
      ) : none ? (
        <p className="text-xs text-muted-foreground">
          No LinkedIn account is connected.{" "}
          <Link to="/accounts" className="font-medium text-primary underline-offset-2 hover:underline">
            Connect one
          </Link>
          .
        </p>
      ) : !account?.id ? (
        <p className="text-xs text-warning-fg">{pickHint}</p>
      ) : (
        <p className="text-xs text-muted-foreground">{help}</p>
      )}
    </div>
  );
}
