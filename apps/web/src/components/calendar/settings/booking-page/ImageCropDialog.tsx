import { useEffect, useRef, useState } from "react";
import { Loader2Icon, MinusIcon, MoveIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Slider } from "@/components/ui/slider";
import type { PageImageKind } from "@/lib/api/booking-api";
import { IMAGE_SPECS, MAX_ZOOM, MIN_ZOOM, clampZoom, cropRect, dragView, frameLayout, initialView, nudgeView, renderImage, zoomView, type CropView, type LoadedImage, type PreparedImage } from "@/lib/booking-image";
import { cn } from "@/lib/utils";

const TITLES: Record<PageImageKind, string> = { photo: "Position your photo", cover: "Position your cover", logo: "Check your logo" };
const USE: Record<PageImageKind, string> = { photo: "Use this photo", cover: "Use this cover", logo: "Use this logo" };

/**
 * Crop and size one picture before it is kept for upload. Photo and cover: drag the picture (or use the arrow keys) and zoom with the
 * slider. A logo is not cropped, only made to fit. Nothing leaves the browser here: "Use" hands the finished picture to the page,
 * which uploads it only when the host saves.
 */
export function ImageCropDialog({ kind, loaded, onCancel, onConfirm }: { kind: PageImageKind; loaded: LoadedImage | null; onCancel: () => void; onConfirm: (p: PreparedImage) => void }) {
  const spec = IMAGE_SPECS[kind];
  const aspect = spec.aspect;
  const imgW = loaded?.width ?? 1;
  const imgH = loaded?.height ?? 1;
  const [view, setView] = useState<CropView>({ zoom: 1, cx: 0, cy: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (loaded && aspect) setView(initialView(loaded.width, loaded.height, aspect));
    setError(null);
    setBusy(false);
  }, [loaded, aspect]);

  if (!loaded) return null;
  const rect = aspect ? cropRect(imgW, imgH, aspect, view) : { sx: 0, sy: 0, sw: imgW, sh: imgH };
  const lay = frameLayout(imgW, imgH, rect);

  const onPointerDown = (e: React.PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !aspect) return;
    const w = frame.current?.getBoundingClientRect().width ?? 0;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    drag.current = { x: e.clientX, y: e.clientY };
    setView((v) => dragView(imgW, imgH, aspect, v, dx, dy, w));
  };
  const onPointerUp = () => { drag.current = null; };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!aspect) return;
    const dir: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const d = dir[e.key];
    if (d) {
      e.preventDefault();
      setView((v) => nudgeView(imgW, imgH, aspect, v, d[0], d[1], e.shiftKey));
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      setView((v) => zoomView(imgW, imgH, aspect, v, clampZoom(v.zoom + 0.1)));
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      setView((v) => zoomView(imgW, imgH, aspect, v, clampZoom(v.zoom - 0.1)));
    }
  };
  const setZoom = (z: number) => aspect && setView((v) => zoomView(imgW, imgH, aspect, v, z));

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      onConfirm(await renderImage(kind, loaded, view));
    } catch (e) {
      setError(e instanceof Error ? e.message : "We could not prepare that picture. Try another one.");
      setBusy(false);
    }
  };

  const what = spec.label.toLowerCase();
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onCancel()}>
      <DialogContent className="max-h-[92dvh] max-w-[calc(100%-1.5rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{TITLES[kind]}</DialogTitle>
          <DialogDescription>
            {aspect ? <>Drag the picture to place it, or focus the frame and use the arrow keys. Zoom with the slider. {kind === "photo" ? "Keep the important part in the middle." : null}</> : "A logo is not cropped. It is scaled to fit and keeps see-through parts."}
          </DialogDescription>
        </DialogHeader>

        {aspect ? (
          <div className="space-y-3">
            <div
              ref={frame}
              role="group"
              tabIndex={0}
              aria-label={`Crop area for your ${what}. Arrow keys move the picture, plus and minus zoom.`}
              data-testid="crop-frame"
              data-aspect={aspect}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onKeyDown={onKeyDown}
              style={{ aspectRatio: String(aspect) }}
              className={cn("relative mx-auto w-full cursor-grab touch-none select-none overflow-hidden rounded-xl border bg-muted outline-none ring-offset-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:cursor-grabbing", kind === "photo" ? "max-w-[20rem]" : "max-w-full")}
            >
              <img src={loaded.url} alt="" draggable={false} className="pointer-events-none absolute max-w-none" style={{ width: `${lay.widthPct}%`, height: `${lay.heightPct}%`, left: `${lay.leftPct}%`, top: `${lay.topPct}%` }} />
              <div aria-hidden className="pointer-events-none absolute inset-0 rounded-xl ring-1 ring-inset ring-white/40" style={{ backgroundImage: "linear-gradient(to right, transparent 33.2%, rgba(255,255,255,.35) 33.3%, transparent 33.6%, transparent 66.5%, rgba(255,255,255,.35) 66.6%, transparent 66.9%), linear-gradient(to bottom, transparent 33.2%, rgba(255,255,255,.35) 33.3%, transparent 33.6%, transparent 66.5%, rgba(255,255,255,.35) 66.6%, transparent 66.9%)" }} />
              <span aria-hidden className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] text-white"><MoveIcon className="size-3" /> Drag</span>
            </div>
            <div className="mx-auto flex w-full max-w-[20rem] items-center gap-3 sm:max-w-md">
              <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Zoom out" onClick={() => setZoom(view.zoom - 0.25)} disabled={view.zoom <= MIN_ZOOM}><MinusIcon /></Button>
              <Slider aria-label="Zoom" min={MIN_ZOOM} max={MAX_ZOOM} step={0.05} value={[view.zoom]} onValueChange={(v) => setZoom(v[0] ?? 1)} />
              <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Zoom in" onClick={() => setZoom(view.zoom + 0.25)} disabled={view.zoom >= MAX_ZOOM}><PlusIcon /></Button>
            </div>
            <p className="text-center text-xs text-muted-foreground">Result: {spec.out?.w} by {spec.out?.h} pixels</p>
          </div>
        ) : (
          <div className="flex h-40 items-center justify-center rounded-xl border bg-[length:16px_16px] p-4" style={{ backgroundColor: "hsl(var(--muted))", backgroundImage: "conic-gradient(hsl(var(--border)) 25%, transparent 0 50%, hsl(var(--border)) 0 75%, transparent 0)" }}>
            <img src={loaded.url} alt="Your logo" className="max-h-full max-w-full object-contain" />
          </div>
        )}

        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <p className="text-xs text-muted-foreground">Nothing is uploaded until you save the page. Once saved, your {what} is visible to anyone who has the page link.</p>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
          <Button type="button" disabled={busy} onClick={() => void confirm()}>{busy && <Loader2Icon className="animate-spin" />} {USE[kind]}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
