"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link2Icon, Link2OffIcon, Loader2Icon, SearchIcon, UserRoundIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { LeadModal } from "@/components/crm/LeadModal";
import { useLinkThread } from "@/hooks/useEmailInbox";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi } from "@/lib/api/crm-api";
import { emailInboxApi, type EmailThreadRow } from "@/lib/api/email-inbox-api";
import { queryKeys } from "@/lib/query";
import { initialsOf } from "@/lib/email-inbox";

/** The person or lead a thread belongs to. Opens the Outreach lead modal; "Link to person" and "Unlink" are explicit actions. */
export function LinkedPersonChip({ thread, canWrite }: { thread: EmailThreadRow; canWrite: boolean }) {
  const { workspaceId } = useWorkspace();
  const [modalOpen, setModalOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [q, setQ] = useState("");
  const link = useLinkThread();
  const linked = !!(thread.person_id || thread.lead_id);

  const row = useQuery({
    queryKey: queryKeys.emailInbox.personRow(workspaceId, thread.id),
    queryFn: ({ signal }) => emailInboxApi.personRow(thread.id, signal),
    enabled: modalOpen && linked,
  });
  const people = useQuery({
    queryKey: ["email-inbox", workspaceId, "people-search", q],
    queryFn: ({ signal }) => crmApi.listPeople({ filters: { q }, limit: 8 }, signal),
    enabled: pickerOpen && q.trim().length >= 2,
    staleTime: 15_000,
  });

  const picker = (
    <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
      <PopoverTrigger asChild>
        {linked ? (
          <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="Change the linked person" title="Change link" disabled={!canWrite}>
            <Link2Icon className="size-3.5" />
          </Button>
        ) : (
          <Button type="button" variant="outline" size="sm" className="h-8" disabled={!canWrite}>
            <Link2Icon className="mr-1.5 size-3.5" />
            Link to person
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-2 p-2">
        <div className="relative">
          <SearchIcon className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people by name or email" className="h-8 pl-8 text-sm" aria-label="Search people" />
        </div>
        <div className="max-h-56 space-y-0.5 overflow-y-auto">
          {q.trim().length < 2 && <p className="px-2 py-3 text-xs text-muted-foreground">Type at least 2 letters. Linking is never automatic unless the email address matches exactly.</p>}
          {people.isFetching && <div className="flex justify-center py-3"><Loader2Icon className="size-4 animate-spin text-muted-foreground" /></div>}
          {people.data?.items.length === 0 && !people.isFetching && <p className="px-2 py-3 text-xs text-muted-foreground">No one matches.</p>}
          {people.data?.items.map((p) => (
            <button
              key={p.id}
              type="button"
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              onClick={() => {
                setPickerOpen(false);
                link.mutate({ id: thread.id, input: { person_id: p.id } });
              }}
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-medium">{initialsOf(p.full_name || "?")}</span>
              <span className="min-w-0">
                <span className="block truncate">{p.full_name || "Unnamed"}</span>
                <span className="block truncate text-xs text-muted-foreground">{[p.headline, p.company_name].filter(Boolean).join(" · ") || p.primary_email}</span>
              </span>
            </button>
          ))}
        </div>
        {linked && (
          <Button type="button" variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" onClick={() => { setPickerOpen(false); link.mutate({ id: thread.id, input: { unlink: true } }); }}>
            <Link2OffIcon className="mr-1.5 size-3.5" />
            Unlink this thread
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );

  if (!linked) return picker;
  return (
    <>
      <div className="inline-flex items-center rounded-md border bg-card">
        <button
          type="button"
          className="inline-flex h-8 items-center gap-1.5 rounded-l-md px-2.5 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setModalOpen(true)}
          title={thread.link_source === "manual" ? "Linked by a person" : "Matched by email address"}
        >
          <UserRoundIcon className="size-3.5 text-muted-foreground" />
          <span className="max-w-40 truncate">{thread.linked_name || "Linked person"}</span>
        </button>
        {picker}
      </div>
      {modalOpen && (
        <LeadModal
          row={row.data ?? null}
          rows={row.data ? [row.data] : []}
          onClose={() => setModalOpen(false)}
          onNavigate={() => undefined}
        />
      )}
    </>
  );
}
