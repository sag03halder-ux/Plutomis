"use client";

import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertCircleIcon, FileAudioIcon, Loader2Icon, UploadIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { useInvalidateMeetingNotes, useMeetingNotesSettings } from "@/hooks/useMeetingNotes";
import { ApiError } from "@/lib/api/http";
import { meetingNotesErrorMessage, uploadRecording } from "@/lib/api/meeting-notes-api";
import { BookingPicker } from "./BookingPicker";
import { DisclosureCard } from "./Disclosure";

const ACCEPT = ".webm,.mp3,.m4a,.mp4,.wav,audio/webm,audio/mpeg,audio/mp4,video/mp4,audio/wav,audio/x-wav";
const sizeText = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Manual upload: a recording the extension could not make (a Zoom cloud recording, a phone call recorded elsewhere). It belongs to a booked meeting. */
export function UploadNoteDialog({ open, onOpenChange, bookingId: presetBooking = null, lockBooking = false }: { open: boolean; onOpenChange: (o: boolean) => void; bookingId?: string | null; lockBooking?: boolean }) {
  const settings = useMeetingNotesSettings();
  const navigate = useNavigate();
  const invalidate = useInvalidateMeetingNotes();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [booking, setBooking] = useState<string | null>(presetBooking);
  const [other, setOther] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<{ message: string; cap?: { used: number; cap: number } } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setFile(null);
      setTitle("");
      setBooking(presetBooking);
      setOther(false);
      setProgress(null);
      setError(null);
    } else abort.current?.abort();
  }, [open, presetBooking]);

  const s = settings.data;
  const maxMb = s?.max_upload_mb ?? 24;
  const needsConsent = !!s && !s.consent.accepted;
  const canOther = !!s && s.can_manage && s.settings.allow_other_recordings;
  const tooBig = !!file && file.size > maxMb * 1024 * 1024;
  const uploading = progress !== null;
  const ready = !!file && !tooBig && (!!booking || other) && !needsConsent && !uploading;

  const submit = async () => {
    if (!file) return;
    setError(null);
    setProgress(0);
    abort.current = new AbortController();
    try {
      const out = await uploadRecording(file, { bookingId: other ? null : booking, otherRecording: other, title: title.trim() || undefined, signal: abort.current.signal, onProgress: setProgress });
      await invalidate();
      onOpenChange(false);
      navigate(`/meeting-notes/${out.id}`);
    } catch (e) {
      setProgress(null);
      if (e instanceof ApiError && e.code === "minutes_cap_reached") {
        const b = e.body as { used_minutes?: number; cap_minutes?: number } | null;
        setError({ message: e.message, cap: b?.used_minutes !== undefined ? { used: b.used_minutes, cap: b.cap_minutes ?? 0 } : undefined });
      } else if (!(e instanceof ApiError && e.message === "Upload cancelled")) setError({ message: meetingNotesErrorMessage(e) });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !uploading && onOpenChange(o)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Upload a recording</DialogTitle>
          <DialogDescription>For a call the browser extension could not record, for example a Zoom cloud recording. It is transcribed and summarized like any other, and the file is deleted afterwards.</DialogDescription>
        </DialogHeader>

        {settings.isPending ? (
          <Skeleton className="h-40 w-full" />
        ) : settings.isError ? (
          <Alert variant="destructive"><AlertCircleIcon className="size-4" /><AlertDescription>Could not load the meeting notes settings. <button className="underline" onClick={() => void settings.refetch()}>Try again</button></AlertDescription></Alert>
        ) : needsConsent ? (
          <DisclosureCard disclosure={s!.disclosure} onAccepted={() => void settings.refetch()} className="rounded-lg border p-4" />
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="mn-file">Recording</Label>
              <input id="mn-file" ref={input} type="file" accept={ACCEPT} className="sr-only" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setError(null); }} />
              <button type="button" onClick={() => input.current?.click()} disabled={uploading} className="flex w-full items-center gap-3 rounded-lg border border-dashed p-3 text-left text-sm hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted">{file ? <FileAudioIcon className="size-4" aria-hidden /> : <UploadIcon className="size-4" aria-hidden />}</span>
                <span className="min-w-0">
                  <span className="block truncate font-medium">{file ? file.name : "Choose a file"}</span>
                  <span className="block text-xs text-muted-foreground">{file ? sizeText(file.size) : `webm, mp3, m4a, mp4 or wav, up to ${maxMb} MB`}</span>
                </span>
              </button>
              {tooBig && <p className="text-xs text-destructive" role="alert">This file is {sizeText(file!.size)}. The limit on this server is {maxMb} MB.</p>}
            </div>

            {!other && (
              <div className="space-y-1.5">
                <Label>Which booked meeting is it?</Label>
                {lockBooking && presetBooking ? <p className="rounded-lg border bg-muted/30 p-2.5 text-sm">This meeting.</p> : <BookingPicker value={booking} onChange={setBooking} />}
              </div>
            )}
            {canOther && (
              <div className="flex items-start gap-2 rounded-lg border p-3">
                <Checkbox id="mn-other" checked={other} onCheckedChange={(v) => setOther(v === true)} className="mt-0.5" />
                <Label htmlFor="mn-other" className="text-sm font-normal leading-5">This recording is not tied to a booking<span className="block text-xs text-muted-foreground">Only owners and admins can do this. It is private to you and noted on the timeline.</span></Label>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="mn-title">Title <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="mn-title" value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} placeholder="Call with Priya, pricing" />
            </div>

            {uploading && (
              <div className="space-y-1.5" role="status">
                <Progress value={Math.round((progress ?? 0) * 100)} />
                <p className="text-xs text-muted-foreground">{progress! < 1 ? `Uploading ${Math.round((progress ?? 0) * 100)}%` : "Uploaded. Starting the transcript."}</p>
              </div>
            )}
            {error && (
              <Alert variant="destructive" data-testid="upload-error">
                <AlertCircleIcon className="size-4" />
                <AlertDescription>
                  {error.message}
                  {error.cap && <span className="mt-1 block text-xs">{error.cap.used} of {error.cap.cap} minutes used this month. An admin can raise the limit in <Link to="/settings?tab=meeting-notes" className="underline" onClick={() => onOpenChange(false)}>Settings</Link>.</span>}
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => (uploading ? abort.current?.abort() : onOpenChange(false))}>{uploading ? "Cancel upload" : "Close"}</Button>
          {!needsConsent && <Button onClick={submit} disabled={!ready}>{uploading && <Loader2Icon className="animate-spin" />} Upload and transcribe</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
