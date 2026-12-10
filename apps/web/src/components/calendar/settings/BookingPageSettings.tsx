"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircleIcon, CheckIcon, CopyIcon, EyeIcon, ExternalLinkIcon, GlobeIcon, Loader2Icon, PencilIcon, XIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useHostPage, useInvalidateBooking, useMeetingTypes } from "@/hooks/useBooking";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { API_URL } from "@/lib/auth-api";
import { COVER_PRESETS, bookingApi, bookingErrorMessage, type CoverPreset, type PageImageKind } from "@/lib/api/booking-api";
import { ACCENTS, accentStyle, accentSwatch } from "@/lib/booking-accent";
import { fieldErrors } from "@/lib/booking-form";
import { imageErrorMessage } from "@/lib/booking-image";
import { ABOUT_MAX, HEADLINE_MAX, blankForm, formFromPage, hasLinkProblem, imageSrc, sameForm, toPreviewMeetingTypes, toPreviewPage, toSaveBody, type PreviewImages, type ProfileForm } from "@/lib/booking-profile";
import { hoursMinutesLabel } from "@/lib/calendar-time";
import { cn } from "@/lib/utils";
import { FOCUS_RING } from "../calendar-ui";
import { COVER_PRESET_LABELS, CoverPresetThumb } from "./booking-page/CoverPresetThumb";
import { useStickyRails } from "@/components/ds/useStickyRails";
import { ImageField, type StagedImage } from "./booking-page/ImageField";
import { LinksEditor } from "./booking-page/LinksEditor";
import { PreviewPane, type PreviewDevice } from "./booking-page/PreviewPane";

type Staged = Partial<Record<PageImageKind, StagedImage>>;
const KINDS: PageImageKind[] = ["photo", "cover", "logo"];

const Counter = ({ value, max }: { value: string; max: number }) => <span className={cn("text-xs tabular-nums", value.length > max * 0.9 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>{value.length}/{max}</span>;

export function BookingPageSettings() {
  // the preview stays in view beside the long form (from lg up)
  useStickyRails();
  const { canWrite } = useWorkspaceRole();
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  const q = useHostPage();
  const typesQ = useMeetingTypes();
  const invalidate = useInvalidateBooking();
  const data = q.data;
  const page = data?.page ?? null;
  const [f, setF] = useState<ProfileForm>(() => blankForm(""));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [staged, setStaged] = useState<Staged>({});
  const [uploadErrors, setUploadErrors] = useState<Partial<Record<PageImageKind, string>>>({});
  const [attempted, setAttempted] = useState(false);
  const [device, setDevice] = useState<PreviewDevice>("phone");
  const [mobileView, setMobileView] = useState<"edit" | "preview">("edit");
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  // blob urls of staged pictures are released when they are replaced, discarded, saved, or the screen closes
  const stagedRef = useRef<Staged>({});
  stagedRef.current = staged;
  useEffect(() => () => { for (const s of Object.values(stagedRef.current)) if (s?.kind === "set") URL.revokeObjectURL(s.url); }, []);

  useEffect(() => {
    if (!data) return;
    if (data.page) {
      setF(formFromPage(data.page));
    } else {
      const active = data.meeting_types.filter((t) => t.is_active);
      setF({ ...blankForm(data.suggested_slug ?? ""), meeting_type_ids: active.map((t) => t.id) });
    }
    setErrors({});
  }, [data]);

  const saved: ProfileForm | null = page ? formFromPage(page) : null;
  const dirty = !saved || !sameForm(saved, f) || Object.keys(staged).length > 0;
  const stagedCount = Object.keys(staged).length;
  const stage = (kind: PageImageKind, s: StagedImage | undefined) => {
    setUploadErrors((e) => ({ ...e, [kind]: undefined }));
    setStaged((cur) => {
      const next = { ...cur };
      if (s) next[kind] = s;
      else delete next[kind];
      return next;
    });
  };
  const discard = () => {
    for (const s of Object.values(staged)) if (s?.kind === "set") URL.revokeObjectURL(s.url);
    setStaged({});
    setUploadErrors({});
    setAttempted(false);
    if (saved) setF(saved);
  };

  // slug availability, checked as the person types
  const [debounced, setDebounced] = useState(f.slug);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(f.slug), 350);
    return () => clearTimeout(t);
  }, [f.slug]);
  const slugCheck = useQuery({
    queryKey: ["booking", workspaceId, "slug-check", debounced],
    enabled: !!workspaceId && debounced.length >= 1 && debounced !== page?.slug,
    retry: false,
    staleTime: 10_000,
    queryFn: ({ signal }) => bookingApi.slugCheck(debounced, {}, signal),
  });
  const slugState: { ok: boolean; text: string } | null =
    debounced !== f.slug || !f.slug ? null : f.slug === page?.slug ? { ok: true, text: "This is your address." } : slugCheck.data ? (slugCheck.data.available ? { ok: true, text: "This address is free." } : { ok: false, text: slugCheck.data.reason ?? "This address is taken." }) : null;

  const save = useMutation({
    mutationFn: async () => {
      // the text first: it creates the page when there is none yet, and its version check catches a change made elsewhere
      const needText = !page || !sameForm(formFromPage(page), f);
      if (needText) await bookingApi.putPage(toSaveBody(f, page?.version));
      const failures: Partial<Record<PageImageKind, string>> = {};
      const done: PageImageKind[] = [];
      for (const kind of KINDS) {
        const s = staged[kind];
        if (!s) continue;
        try {
          if (s.kind === "set") await bookingApi.uploadPageImage(kind, s.blob, s.filename);
          else await bookingApi.removePageImage(kind);
          done.push(kind);
        } catch (e) {
          failures[kind] = imageErrorMessage(e, kind);
        }
      }
      return { failures, done, needText };
    },
    onSuccess: ({ failures, done, needText }) => {
      setStaged((cur) => {
        const next = { ...cur };
        for (const k of done) {
          const s = next[k];
          if (s?.kind === "set") URL.revokeObjectURL(s.url);
          delete next[k];
        }
        return next;
      });
      setUploadErrors(failures);
      setErrors({});
      const failed = Object.keys(failures).length;
      if (failed) toast.error(needText ? "The page text was saved, but a picture was not uploaded" : "A picture was not uploaded", { description: Object.values(failures)[0] });
      else toast.success(f.is_enabled ? "Booking page saved and live" : "Booking page saved");
      void invalidate();
    },
    onError: (e: Error) => {
      const fe = fieldErrors(e);
      if ((e as { code?: string }).code === "slug_taken") fe.slug = "That address is taken. Try another.";
      setErrors(fe);
      toast.error(bookingErrorMessage(e));
      void invalidate();
    },
  });

  const activeTypes = useMemo(() => (data?.meeting_types ?? []).filter((t) => t.is_active), [data]);
  const url = `${origin}/book/${f.slug || "your-name"}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied");
    } catch {
      toast.message("Copy this link", { description: url });
    }
  };

  const chosen = activeTypes.filter((t) => f.meeting_type_ids.includes(t.id));
  const previewImages: PreviewImages = {
    photo: staged.photo ? (staged.photo.kind === "set" ? staged.photo.url : null) : page?.photo_url ?? null,
    cover: staged.cover ? (staged.cover.kind === "set" ? staged.cover.url : null) : page?.cover_url ?? null,
    logo: staged.logo ? (staged.logo.kind === "set" ? staged.logo.url : null) : page?.logo_url ?? null,
  };
  const previewPage = useMemo(() => toPreviewPage(f, previewImages, user?.name ?? ""), [f, previewImages.photo, previewImages.cover, previewImages.logo, user?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const previewTypes = useMemo(() => toPreviewMeetingTypes(chosen, typesQ.data), [chosen, typesQ.data]);

  if (q.isPending) return <div className="grid gap-4 lg:grid-cols-[1fr_24rem]"><Skeleton className="h-96" /><Skeleton className="h-72" /></div>;
  if (q.isError) {
    const missing = (q.error as { code?: string }).code === "migration_missing";
    return (
      <Alert variant="destructive">
        <AlertCircleIcon className="size-4" />
        <AlertTitle>{missing ? "Booking pages are not set up on this server yet" : "We could not load your booking page"}</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">{(q.error as Error).message}<Button size="sm" variant="outline" onClick={() => void q.refetch()}>Try again</Button></AlertDescription>
      </Alert>
    );
  }

  const toggleType = (id: string) => setF((x) => ({ ...x, meeting_type_ids: x.meeting_type_ids.includes(id) ? x.meeting_type_ids.filter((i) => i !== id) : [...x.meeting_type_ids, id] }));
  const linkProblem = hasLinkProblem(f.links);
  const coverShown = staged.cover ? staged.cover.kind === "set" : !!page?.cover_url;
  // a built-in cover replaces an uploaded one, so choosing it takes the upload away (when the host saves)
  const chooseCover = (p: CoverPreset | null) => {
    setF((x) => ({ ...x, cover_preset: p }));
    if (p && coverShown) {
      const s = staged.cover;
      if (s?.kind === "set") URL.revokeObjectURL(s.url);
      stage("cover", page?.cover_url ? { kind: "remove" } : undefined);
    }
  };
  const saveDisabled = save.isPending || !f.slug || slugState?.ok === false || linkProblem;
  const imgSrc = (u: string | null | undefined) => imageSrc(u, API_URL);

  const onPresetKey = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = COVER_PRESETS[(i + d + COVER_PRESETS.length) % COVER_PRESETS.length]!;
    chooseCover(next);
    (e.currentTarget.parentElement?.querySelector(`[data-preset="${next}"]`) as HTMLElement | null)?.focus();
  };

  return (
    <div className="pb-24">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Booking page</h2>
          <p className="text-sm text-muted-foreground">A public page where anyone can book a time with you. No account needed. Only the times you offer are shown.</p>
        </div>
      </div>

      <div className="sticky top-2 z-20 mb-4 flex w-fit gap-1 rounded-full border bg-card p-1 shadow-sm lg:hidden" role="group" aria-label="Edit or preview">
        <button type="button" aria-pressed={mobileView === "edit"} onClick={() => setMobileView("edit")} className={cn("flex items-center gap-1.5 rounded-full px-3 py-1 text-sm", FOCUS_RING, mobileView === "edit" ? "bg-primary text-primary-foreground" : "text-muted-foreground")}><PencilIcon className="size-3.5" /> Edit</button>
        <button type="button" aria-pressed={mobileView === "preview"} onClick={() => setMobileView("preview")} className={cn("flex items-center gap-1.5 rounded-full px-3 py-1 text-sm", FOCUS_RING, mobileView === "preview" ? "bg-primary text-primary-foreground" : "text-muted-foreground")}><EyeIcon className="size-3.5" /> Preview</button>
      </div>

      {!canWrite && (
        <Alert className="mb-5"><AlertCircleIcon className="size-4" /><AlertTitle>You can look, not change</AlertTitle><AlertDescription>Your role in this workspace is view only. An admin or owner can change the booking page.</AlertDescription></Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
        <div className={cn("space-y-5", mobileView === "preview" && "max-lg:hidden")}>
          <Card>
            <CardContent className="space-y-4 p-4">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-0.5">
                  <Label htmlFor="bp-enabled" className="text-sm font-medium">Page is live</Label>
                  <p className="text-xs text-muted-foreground">Switched off, the address answers "This link is not valid" to everyone.</p>
                </div>
                <Switch id="bp-enabled" checked={f.is_enabled} disabled={!canWrite} onCheckedChange={(v) => setF({ ...f, is_enabled: v })} />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="bp-slug">Address</Label>
                <div className="flex min-w-0 items-center rounded-md border bg-background focus-within:border-primary">
                  <span className="shrink-0 pl-3 text-sm text-muted-foreground">{origin.replace(/^https?:\/\//, "")}/book/</span>
                  <Input id="bp-slug" className="border-0 shadow-none focus-visible:ring-0" value={f.slug} disabled={!canWrite} maxLength={48} placeholder="your-name" aria-invalid={!!errors.slug || slugState?.ok === false} aria-describedby="bp-slug-help" onChange={(e) => setF({ ...f, slug: e.target.value.toLowerCase().replace(/\s+/g, "-") })} />
                </div>
                <p id="bp-slug-help" className={cn("flex items-center gap-1 text-xs", errors.slug || slugState?.ok === false ? "text-destructive" : slugState?.ok ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")} role={errors.slug ? "alert" : undefined}>
                  {errors.slug ? errors.slug : slugState ? <>{slugState.ok ? <CheckIcon className="size-3" /> : <XIcon className="size-3" />} {slugState.text}</> : "3 to 48 lowercase letters, digits and dashes. Changing it breaks links you already shared."}
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="bp-title">Title</Label>
                <Input id="bp-title" value={f.title} disabled={!canWrite} maxLength={120} placeholder="Book a call" onChange={(e) => setF({ ...f, title: e.target.value })} />
                {errors.title && <p className="text-xs text-destructive" role="alert">{errors.title}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bp-intro">Short intro</Label>
                <Textarea id="bp-intro" rows={3} value={f.intro} disabled={!canWrite} maxLength={1000} placeholder="What to expect from the meeting" onChange={(e) => setF({ ...f, intro: e.target.value })} />
                {errors.intro && <p className="text-xs text-destructive" role="alert">{errors.intro}</p>}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Pictures</CardTitle>
              <CardDescription>All optional. The page looks complete without them.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="flex gap-3 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2.5 text-sm" role="note" data-testid="public-note">
                <GlobeIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                <p><span className="font-medium">Your photo, cover and logo are public.</span> Anyone who has your page link can see them. Only add pictures you are happy to share.</p>
              </div>

              <ImageField kind="photo" label="Photo" help="A square picture of you. It is cropped to a square and sized to 512 by 512 pixels. JPEG, PNG or WebP." savedSrc={imgSrc(page?.photo_url)} staged={staged.photo} onStage={(s) => stage("photo", s)} disabled={!canWrite} uploadError={uploadErrors.photo} />
              <Separator />
              <ImageField kind="cover" label="Cover" help="The wide picture at the top of your page. Upload your own (1600 by 480 pixels after cropping) or pick a built-in one." savedSrc={imgSrc(page?.cover_url)} staged={staged.cover} onStage={(s) => stage("cover", s)} disabled={!canWrite} uploadError={uploadErrors.cover}>
                <div className="space-y-2" style={accentStyle(f.accent)}>
                  <p className="text-xs font-medium text-muted-foreground" id="bp-presets-label">Or use a built-in cover</p>
                  <div role="radiogroup" aria-labelledby="bp-presets-label" className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                    {COVER_PRESETS.map((p, i) => {
                      const on = !coverShown && f.cover_preset === p;
                      return (
                        <button
                          key={p}
                          type="button"
                          role="radio"
                          data-preset={p}
                          aria-checked={on}
                          aria-label={`${COVER_PRESET_LABELS[p]} cover`}
                          disabled={!canWrite}
                          tabIndex={on || (!f.cover_preset && i === 0) || (coverShown && i === 0) ? 0 : -1}
                          onClick={() => chooseCover(p)}
                          onKeyDown={(e) => onPresetKey(e, i)}
                          className={cn("group space-y-1 rounded-lg p-1 text-center transition-colors disabled:opacity-60", FOCUS_RING, on ? "bg-primary/10 ring-2 ring-primary" : "hover:bg-muted")}
                        >
                          <span className="block overflow-hidden rounded-md border"><CoverPresetThumb preset={p} className="block h-9 w-full" /></span>
                          <span className="flex items-center justify-center gap-1 text-[11px] text-muted-foreground">{on && <CheckIcon className="size-3 text-primary" aria-hidden />}{COVER_PRESET_LABELS[p]}</span>
                        </button>
                      );
                    })}
                  </div>
                  {coverShown && canWrite && <p className="text-xs text-muted-foreground">Choosing a built-in cover replaces your own picture when you save.</p>}
                </div>
              </ImageField>
              <Separator />
              <ImageField kind="logo" label="Company logo" help="Shown as a small chip next to your headline. Scaled to fit within 256 pixels, transparency is kept." savedSrc={imgSrc(page?.logo_url)} staged={staged.logo} onStage={(s) => stage("logo", s)} disabled={!canWrite} uploadError={uploadErrors.logo} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">About you</CardTitle>
              <CardDescription>What visitors read before they pick a time. Plain text only.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between"><Label htmlFor="bp-headline">Headline</Label><Counter value={f.headline} max={HEADLINE_MAX} /></div>
                <Input id="bp-headline" value={f.headline} disabled={!canWrite} maxLength={HEADLINE_MAX} placeholder="Founder at Your Company" aria-invalid={!!errors.headline} onChange={(e) => setF({ ...f, headline: e.target.value })} />
                {errors.headline && <p className="text-xs text-destructive" role="alert">{errors.headline}</p>}
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between"><Label htmlFor="bp-about">About</Label><Counter value={f.about} max={ABOUT_MAX} /></div>
                <Textarea id="bp-about" rows={5} value={f.about} disabled={!canWrite} maxLength={ABOUT_MAX} placeholder="A few lines on who you are and who you help." aria-invalid={!!errors.about} onChange={(e) => setF({ ...f, about: e.target.value })} />
                {errors.about && <p className="text-xs text-destructive" role="alert">{errors.about}</p>}
              </div>
              <div className="space-y-1.5">
                <Label id="bp-links-label">Links</Label>
                <LinksEditor rows={f.links} onChange={(links) => setF({ ...f, links })} disabled={!canWrite} showAll={attempted} />
                {errors.links && <p className="text-xs text-destructive" role="alert">{errors.links}</p>}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Meeting types on the page</CardTitle>
              <CardDescription>Visitors can only book the types you tick. Types that are switched off cannot be offered.</CardDescription>
            </CardHeader>
            <CardContent>
              {activeTypes.length === 0 ? (
                <p className="text-sm text-muted-foreground">You have no active meeting types. <Link className="font-medium text-primary underline underline-offset-2" to="/calendar?tab=settings&section=types">Create one</Link> first.</p>
              ) : (
                <ul className="space-y-1" aria-label="Meeting types on the page">
                  {activeTypes.map((t) => {
                    const on = f.meeting_type_ids.includes(t.id);
                    return (
                      <li key={t.id}>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={on}
                          disabled={!canWrite}
                          onClick={() => toggleType(t.id)}
                          className={cn("flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors", FOCUS_RING, on ? "border-primary/50 bg-primary/5" : "hover:bg-muted")}
                        >
                          <span className={cn("flex size-4 shrink-0 items-center justify-center rounded border", on ? "border-primary bg-primary text-primary-foreground" : "border-input")}>{on && <CheckIcon className="size-3" />}</span>
                          <span className="min-w-0 flex-1 truncate text-sm font-medium">{t.name}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{hoursMinutesLabel(t.duration_min)}{t.link_only ? ", external page" : ""}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {errors.meeting_type_ids && <p className="mt-2 text-xs text-destructive" role="alert">{errors.meeting_type_ids}</p>}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Look and confirmation</CardTitle>
              <CardDescription>The accent uses one of the app's colours.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div role="radiogroup" aria-label="Accent colour" className="flex flex-wrap gap-2">
                {ACCENTS.map((a) => (
                  <button
                    key={a.value}
                    type="button"
                    role="radio"
                    aria-checked={f.accent === a.value}
                    disabled={!canWrite}
                    onClick={() => setF({ ...f, accent: a.value })}
                    className={cn("flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors", FOCUS_RING, f.accent === a.value ? "border-primary bg-primary/5" : "hover:bg-muted")}
                  >
                    <span className="size-4 rounded-full border" style={{ background: accentSwatch(a.value) }} aria-hidden />
                    {a.label}
                    {f.accent === a.value && <CheckIcon className="size-3.5" aria-hidden />}
                  </button>
                ))}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bp-confirm">Message after booking</Label>
                <Textarea id="bp-confirm" rows={2} value={f.confirmation_message} disabled={!canWrite} maxLength={1000} placeholder="Thanks for booking. I look forward to talking." onChange={(e) => setF({ ...f, confirmation_message: e.target.value })} />
                <p className="text-xs text-muted-foreground">Shown on the confirmation screen, together with the time and the calendar download.</p>
              </div>
            </CardContent>
          </Card>
        </div>

        <aside className={cn("space-y-4 lg:sticky lg:top-4 lg:max-h-[calc(100svh-2rem)] lg:self-start lg:overflow-y-auto", mobileView === "edit" && "max-lg:hidden")} aria-label="Preview">
          <PreviewPane page={previewPage} meetingTypes={previewTypes} apiBase={API_URL} url={url} device={device} onDevice={setDevice} />
          <div className="flex items-center gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs">
            <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate" title={url}>{url}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => void copy()} disabled={!f.slug}><CopyIcon /> Copy link</Button>
            {page?.is_enabled && !dirty && (
              <Button asChild size="sm" variant="outline"><a href={`/book/${page.slug}`} target="_blank" rel="noopener noreferrer"><ExternalLinkIcon /> Open page</a></Button>
            )}
          </div>
          {!page && <p className="text-xs text-muted-foreground">Save to create the page. It stays off until you switch it on.</p>}
        </aside>
      </div>

      {canWrite && dirty && (
        <div className="fixed inset-x-4 bottom-4 z-10 mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 shadow-lg lg:left-[calc(var(--sidebar-width,16rem)+1rem)]" role="region" aria-label="Unsaved changes">
          <div className="min-w-0">
            <p className="text-sm font-medium">{page ? "You have unsaved changes." : "Save to create your booking page."}</p>
            {stagedCount > 0 && <p className="text-xs text-muted-foreground">{stagedCount === 1 ? "1 picture" : `${stagedCount} pictures`} will be uploaded when you save.</p>}
            {linkProblem && <p className="text-xs text-destructive">Fix the links marked in red to save.</p>}
          </div>
          <div className="flex gap-2">
            {(page || stagedCount > 0) && <Button variant="outline" disabled={save.isPending} onClick={discard}>Discard</Button>}
            <Button
              disabled={saveDisabled}
              onClick={() => { setAttempted(true); save.mutate(); }}
            >
              {save.isPending && <Loader2Icon className="animate-spin" />} {save.isPending ? "Saving" : "Save booking page"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
