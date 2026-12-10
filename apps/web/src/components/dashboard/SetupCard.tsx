"use client";

import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { SectionCard, Stepper } from "@/components/ds";

/** First run: no LinkedIn account and no campaign yet. Three steps, the first one open. */
export function SetupCard({ hasAccount, onNewCampaign }: { hasAccount: boolean; onNewCampaign: () => void }) {
  return (
    <SectionCard title="Set up your first campaign" description="Three steps and you are sending.">
      <Stepper
        current={hasAccount ? 1 : 0}
        steps={[
          { id: "account", label: "Connect LinkedIn", description: "The account your messages go out from." },
          { id: "list", label: "Add people", description: "Import or search for the people to contact." },
          { id: "campaign", label: "Start a campaign", description: "Pick the list and write the sequence." },
        ]}
        className="mb-4"
      />
      <div className="flex flex-wrap gap-2">
        {!hasAccount ? (
          <Button asChild>
            <Link to="/accounts">Connect LinkedIn</Link>
          </Button>
        ) : (
          <>
            <Button asChild variant="outline">
              <Link to="/leads">Add people</Link>
            </Button>
            <Button onClick={onNewCampaign}>New campaign</Button>
          </>
        )}
      </div>
    </SectionCard>
  );
}
