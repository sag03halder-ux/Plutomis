import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { InlineNotice } from "@/components/campaigns/targeting/InlineNotice";
import { useLinkedInAccounts } from "@/hooks/useInbox";

/**
 * What a screen shows when the LinkedIn account behind a conversation was removed from the workspace: what happened, in plain words,
 * and a way forward. The person chooses the account; nothing is ever picked for them, and nothing is changed on the lead (it only
 * decides which account this screen reads or sends through right now).
 */
export function ChooseAccountNotice({
  onChoose,
  action = "Use this account",
  children,
  busy,
}: {
  onChoose: (accountId: string) => void;
  /** the button label, for example "Load with this account" or "Send from this account" */
  action?: string;
  children?: React.ReactNode;
  busy?: boolean;
}) {
  const accounts = useLinkedInAccounts();
  const [value, setValue] = useState("");
  const usable = ((accounts.data ?? []) as any[]).filter((a) => a.status === "active");
  return (
    <InlineNotice tone="warning" title="The LinkedIn account for this conversation was removed">
      <p>{children ?? "Choose another account to continue. Nothing is sent or changed until you do."}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {usable.length > 0 ? (
          <>
            <Select value={value} onValueChange={setValue}>
              <SelectTrigger className="h-9 w-56 max-sm:h-11 max-sm:w-full" aria-label="LinkedIn account">
                <SelectValue placeholder="Pick another account" />
              </SelectTrigger>
              <SelectContent>
                {usable.map((a) => (
                  <SelectItem key={a.id} value={a.id}>{a.name || a.account_name || "LinkedIn account"}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="sm" disabled={!value || busy} onClick={() => onChoose(value)} className="max-sm:h-11">{action}</Button>
          </>
        ) : (
          <Button asChild size="sm" variant="outline" className="max-sm:h-11">
            <Link to="/accounts">{accounts.isLoading ? "Loading accounts" : "Connect a LinkedIn account"}</Link>
          </Button>
        )}
      </div>
    </InlineNotice>
  );
}
