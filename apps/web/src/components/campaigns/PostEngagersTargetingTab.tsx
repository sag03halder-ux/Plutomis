"use client";

import { useState } from "react";
import { Loader2, Search, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { leadsApi } from "@/lib/api/leads-api";
import { feedApi } from "@/lib/api/feed-api";
import { toast } from "sonner";
import { AccountPicker, AudienceRail, ImportCountField, SetupStep, TargetingLayout } from "./targeting";
import { EngagerPreview, type EngagerProfile } from "./targeting/engagers/EngagerPreview";

interface PostEngagersTargetingTabProps {
  isLeadSheet?: boolean;
  account?: { id: string; name?: string } | null;
  accounts?: Array<{ id: string; name?: string }>;
  onAccountChange?: (accountId: string) => void;
  onLeadsImported?: (count: number) => void;
  leadSheetId?: string;
  campaign?: { id?: string };
  workspaceId?: string;
}

function extractSocialId(url: string): string | null {
  const trimmed = url.trim();

  const activityMatch = trimmed.match(/activity[-:]?(\d{10,})/i);
  if (activityMatch) return activityMatch[1];

  const ugcMatch = trimmed.match(/ugcPost[-:]?(\d+)/i);
  if (ugcMatch) return `urn:li:ugcPost:${ugcMatch[1]}`;

  const shareMatch = trimmed.match(/share[-:]?(\d+)/i);
  if (shareMatch) return `urn:li:share:${shareMatch[1]}`;

  const urnMatch = trimmed.match(/(urn:li:ugcPost:\d+|urn:li:share:\d+)/i);
  if (urnMatch) return urnMatch[1];

  const parts = trimmed.split("/");
  const last = parts[parts.length - 1].split("?")[0];
  if (last && /^\d{10,}$/.test(last)) return last;
  if (last && /^urn:li:ugcPost:\d+$/i.test(last)) return last;
  if (last && /^urn:li:share:\d+$/i.test(last)) return last;
  return null;
}

export default function PostEngagersTargetingTab({
  account,
  accounts = [],
  onAccountChange,
  onLeadsImported,
  leadSheetId,
  campaign,
  workspaceId,
}: PostEngagersTargetingTabProps) {
  const [postUrl, setPostUrl] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const [isAutoImporting, setIsAutoImporting] = useState(false);
  // String so the box can be cleared while typing (`|| 100` snapped back on every backspace).
  const [autoImportCountText, setAutoImportCountText] = useState("100");
  const autoImportCount = Math.min(Math.max(1, Math.floor(Number(autoImportCountText)) || 0), 800);
  const [engagers, setEngagers] = useState<EngagerProfile[]>([]);
  const [totalEngagers, setTotalEngagers] = useState(0);

  const targetId = leadSheetId || campaign?.id;

  const handleFindEngagers = async () => {
    if (!account || !postUrl.trim()) {
      toast.error("Account and URL required");
      return;
    }
    if (!workspaceId) {
      toast.error("Workspace ID missing. Please refresh and try again.");
      return;
    }
    const socialId = extractSocialId(postUrl);
    if (!socialId) {
      toast.error("Invalid LinkedIn post URL");
      return;
    }
    setIsImporting(true);
    setEngagers([]);
    setTotalEngagers(0);
    try {
      const { data, error } = await feedApi.getPostEngagers({
        post_url: postUrl.trim(),
        account_id: account.id,
        limit: 100,
        workspace_id: workspaceId,
      });
      if (error) {
        toast.error("Failed to find engagers", { description: error.message });
        return;
      }
      // `feedApi.request` already unwraps `body.data` (see feed-api.ts:107),
      // so `data` here IS the inner `{ items, total }` shape — do NOT double-unwrap.
      const items = (data as any)?.items ?? [];
      const total = (data as any)?.total ?? items.length;
      setEngagers(items as EngagerProfile[]);
      setTotalEngagers(total);
      if (items.length === 0) {
        toast.info("No engagers found for this post");
      } else {
        toast.success(`Found ${items.length} engagers${total > items.length ? ` of ${total} total` : ""}`);
      }
    } finally {
      setIsImporting(false);
    }
  };

  // `countOverride` is for "Import all": it used to ignore the preview total and import whatever the small box said (100).
  const handleAutoImport = async (countOverride?: number) => {
    const wanted = typeof countOverride === "number" ? Math.min(Math.max(1, countOverride), 800) : autoImportCount;
    if (!account || !postUrl.trim() || !targetId) {
      toast.error("Account, URL, and lead sheet required");
      return;
    }
    const socialId = extractSocialId(postUrl);
    if (!socialId) {
      toast.error("Invalid LinkedIn post URL");
      return;
    }
    setIsAutoImporting(true);
    try {
      const { error } = await leadsApi.importPostEngagers({
        target_count: wanted,
        account_id: account.id,
        social_id: socialId,
        lead_sheet_id: targetId,
      });
      if (error) {
        toast.error("Auto-import failed", { description: error.message });
        return;
      }
      toast.success("Auto-import started", {
        description: `Importing up to ${wanted} engagers`,
      });
      onLeadsImported?.(0);
    } finally {
      setIsAutoImporting(false);
    }
  };

  const found = engagers.length > 0;
  const headline = found
    ? { value: String(totalEngagers), caption: `${totalEngagers === 1 ? "person engaged" : "people engaged"} with this post. ${engagers.length} shown below.` }
    : isImporting
      ? { value: "Searching", caption: "Looking up who engaged with the post." }
      : { value: "Not searched yet", caption: "Paste a post address, then find who engaged with it." };

  return (
    <div className="mt-4">
      <TargetingLayout
        setup={
          <>
            <SetupStep step={1} title="Source" description="The LinkedIn account that looks up the post." done={!!account}>
              <AccountPicker account={account} accounts={accounts} onChange={onAccountChange} />
            </SetupStep>

            <SetupStep step={2} title="Post Engagers" description="Target users who engaged with a specific LinkedIn post." done={found}>
              <div className="space-y-5">
                <div className="space-y-1.5">
                  <Label htmlFor="targeting-post-url" className="text-sm font-medium">
                    LinkedIn Post URL
                  </Label>
                  <Input
                    id="targeting-post-url"
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    placeholder="https://www.linkedin.com/posts/..."
                    className="h-10 max-sm:h-11"
                    value={postUrl}
                    onChange={(e) => {
                      setPostUrl(e.target.value);
                      // The preview belongs to the URL it was fetched for; leaving it up while the URL changes
                      // made "Import all" look like it applied to the new post.
                      if (engagers.length > 0) { setEngagers([]); setTotalEngagers(0); }
                    }}
                  />
                  <p className="text-xs text-muted-foreground">We'll find everyone who liked, commented, or shared this post.</p>
                </div>
                <div className="rounded-lg border bg-muted/30 p-3">
                  <h4 className="text-sm font-medium">What you'll get</h4>
                  <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-muted-foreground">
                    <li>Users who reacted to the post (Like, Celebrate, etc.)</li>
                    <li>Users who commented on the post</li>
                    <li>Users who shared or reposted the post</li>
                    <li>Total engagement metrics and breakdown</li>
                  </ul>
                </div>
              </div>
            </SetupStep>
          </>
        }
        rail={
          <AudienceRail state={found ? "ready" : isImporting ? "searching" : "idle"} title="Engagers" headline={headline} hideFilters>
            <Button type="button" onClick={handleFindEngagers} disabled={isImporting || !account || !postUrl.trim()} className="w-full max-sm:h-11">
              {isImporting ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Search aria-hidden />}
              Find Engagers
            </Button>
            <div className="space-y-3 border-t pt-3">
              <ImportCountField
                id="auto-import-count"
                label="Auto import how many people"
                value={autoImportCountText}
                onChange={(e) => setAutoImportCountText(e.target.value)}
                max={800}
              />
              <Button type="button" variant="outline" onClick={() => handleAutoImport()} disabled={isAutoImporting || !account || !postUrl.trim()} className="w-full max-sm:h-11">
                {isAutoImporting ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Zap aria-hidden />}
                Auto Import
              </Button>
            </div>
          </AudienceRail>
        }
        results={
          found ? (
            <EngagerPreview engagers={engagers} total={totalEngagers} busy={isAutoImporting} canImport={!!targetId} onImportAll={() => handleAutoImport(totalEngagers)} />
          ) : undefined
        }
      />
    </div>
  );
}
