"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { MemberPicker } from "@/components/members/MemberPicker";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useAuth } from "@/contexts/AuthContext";
import { useBrowseChannels } from "@/hooks/useComms";
import { commsApi } from "@/lib/api/comms-api";

const errText = (err: unknown) => (err instanceof Error ? err.message : undefined);

export function CreateChannelDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (id: string) => void }) {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [isPrivate, setPrivate] = useState(false);
  const [members, setMembers] = useState<string[]>([]);

  const create = useMutation({
    mutationFn: () => commsApi.createChannel({ name, topic: topic.trim() || undefined, visibility: isPrivate ? "private" : "public", member_ids: members }),
    onSuccess: (channel) => {
      void queryClient.invalidateQueries({ queryKey: ["comms", workspaceId] });
      onOpenChange(false);
      setName(""); setTopic(""); setPrivate(false); setMembers([]);
      onCreated(channel.id);
    },
    onError: (err) => toast.error("Could not create the channel", { description: errText(err) }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>Create a channel</DialogTitle>
            <DialogDescription>Channels keep a discussion in one place. Anyone in the workspace can find and join a public channel.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="channel-name">Name</Label>
            <Input id="channel-name" autoFocus value={name} maxLength={60} placeholder="for example sales-team" onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="channel-topic">Topic (optional)</Label>
            <Input id="channel-topic" value={topic} maxLength={250} placeholder="What is this channel for?" onChange={(e) => setTopic(e.target.value)} />
          </div>
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <Label htmlFor="channel-private">Private</Label>
              <p className="text-xs text-muted-foreground">Only people you add can see it.</p>
            </div>
            <Switch id="channel-private" checked={isPrivate} onCheckedChange={setPrivate} />
          </div>
          <div className="space-y-1.5">
            <Label>Add people (optional)</Label>
            <MemberPicker multiple value={members.filter((id) => id !== user?.id)} onChange={setMembers} placeholder="Select members" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              {create.isPending && <Loader2Icon className="animate-spin" />}
              Create channel
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function NewDmDialog({ open, onOpenChange, onOpened }: { open: boolean; onOpenChange: (o: boolean) => void; onOpened: (id: string) => void }) {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();
  const [people, setPeople] = useState<string[]>([]);
  const openDm = useMutation({
    mutationFn: () => commsApi.openDm(people),
    onSuccess: ({ conversation }) => {
      void queryClient.invalidateQueries({ queryKey: ["comms", workspaceId] });
      onOpenChange(false);
      setPeople([]);
      onOpened(conversation.id);
    },
    onError: (err) => toast.error("Could not open the conversation", { description: errText(err) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>New direct message</DialogTitle>
          <DialogDescription>Pick one person, or several for a small group. Opening the same people again returns to the same conversation.</DialogDescription>
        </DialogHeader>
        <MemberPicker multiple value={people} onChange={setPeople} placeholder="Select people" />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={people.length === 0 || openDm.isPending} onClick={() => openDm.mutate()}>
            {openDm.isPending && <Loader2Icon className="animate-spin" />}
            Open
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function BrowseChannelsDialog({ open, onOpenChange, onJoined }: { open: boolean; onOpenChange: (o: boolean) => void; onJoined: (id: string) => void }) {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();
  const { data, isLoading, isError, refetch } = useBrowseChannels(open);
  const join = useMutation({
    mutationFn: (id: string) => commsApi.join(id),
    onSuccess: (channel) => {
      void queryClient.invalidateQueries({ queryKey: ["comms", workspaceId] });
      onOpenChange(false);
      onJoined(channel.id);
    },
    onError: (err) => toast.error("Could not join the channel", { description: errText(err) }),
  });
  const channels = data?.conversations ?? [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Browse channels</DialogTitle>
          <DialogDescription>Public channels in this workspace that you have not joined.</DialogDescription>
        </DialogHeader>
        <div className="max-h-80 space-y-1 overflow-y-auto">
          {isLoading ? (
            [0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)
          ) : isError ? (
            <div className="py-6 text-center">
              <p className="text-sm text-muted-foreground">Could not load channels.</p>
              <Button variant="outline" size="sm" className="mt-2" onClick={() => refetch()}>Try again</Button>
            </div>
          ) : channels.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">You have joined every public channel.</p>
          ) : (
            channels.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium"># {c.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{c.topic || `${c.member_count ?? 0} members`}</p>
                </div>
                <Button size="sm" variant="outline" disabled={join.isPending} onClick={() => join.mutate(c.id)}>Join</Button>
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
