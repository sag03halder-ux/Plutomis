import { useEffect, useRef, useState, type ReactNode } from "react";
import { ImageIcon, UndoIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PageImageKind } from "@/lib/api/booking-api";
import { ALLOWED_IMAGE_TYPES, IMAGE_SPECS, ImagePickError, loadImageFile, type LoadedImage, type PreparedImage } from "@/lib/booking-image";
import { cn } from "@/lib/utils";
import { ImageCropDialog } from "./ImageCropDialog";

/** A change to a picture that is kept in the browser until the host saves: a new picture (already cropped and sized), or its removal. */
export type StagedImage = { kind: "set"; blob: Blob; url: string; filename: string; width: number; height: number } | { kind: "remove" };

const SHAPE: Record<PageImageKind, string> = {
  photo: "size-20 rounded-full",
  logo: "h-20 w-20 rounded-xl",
  cover: "h-20 w-full max-w-[16rem] rounded-xl sm:w-64",
};

export function ImageField({ kind, label, help, savedSrc, staged, onStage, disabled, uploadError, children }: {
  kind: PageImageKind;
  label: string;
  help: string;
  /** the saved picture, ready for an <img> (null when there is none) */
  savedSrc: string | null;
  staged: StagedImage | undefined;
  onStage: (s: StagedImage | undefined) => void;
  disabled?: boolean;
  /** why the last upload of this picture failed, shown until the next save */
  uploadError?: string | null;
  /** more controls under the picture, for example the built-in covers */
  children?: ReactNode;
}) {
  const what = IMAGE_SPECS[kind].label.toLowerCase();
  const input = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<LoadedImage | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);

  const shown = staged?.kind === "set" ? staged.url : staged?.kind === "remove" ? null : savedSrc;
  useEffect(() => setBroken(false), [shown]);
  // the file the dialog is working on is released when it closes
  const release = () => setLoaded((l) => { if (l) URL.revokeObjectURL(l.url); return null; });

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setPickError(null);
    try {
      setLoaded(await loadImageFile(file));
    } catch (e) {
      setPickError(e instanceof ImagePickError ? e.message : "We could not read that picture. Try another one.");
    }
  };
  const confirm = (p: PreparedImage) => {
    if (staged?.kind === "set") URL.revokeObjectURL(staged.url);
    onStage({ kind: "set", blob: p.blob, url: URL.createObjectURL(p.blob), filename: p.filename, width: p.width, height: p.height });
    release();
  };
  const clear = () => {
    if (staged?.kind === "set") URL.revokeObjectURL(staged.url);
    onStage(savedSrc ? { kind: "remove" } : undefined);
  };

  const status = staged?.kind === "set" ? "New picture, not saved yet" : staged?.kind === "remove" ? "Will be removed when you save" : savedSrc ? "Saved" : "Not set";
  const err = pickError ?? uploadError ?? null;
  return (
    <div className="space-y-3" data-testid={`image-${kind}`}>
      <div className="flex flex-wrap items-center gap-4">
        <div className={cn("relative flex shrink-0 items-center justify-center overflow-hidden border bg-muted text-muted-foreground", SHAPE[kind])}>
          {shown && !broken ? (
            <img src={shown} alt={`Your ${what}`} className={cn("size-full", kind === "logo" ? "object-contain p-1.5" : "object-cover")} onError={() => setBroken(true)} />
          ) : (
            <ImageIcon className="size-6 opacity-60" aria-hidden />
          )}
        </div>
        <div className="min-w-0 flex-1 basis-40 space-y-1.5">
          <p className="text-sm font-medium">{label}</p>
          <p className="text-xs text-muted-foreground">{help}</p>
          <p className={cn("text-xs", staged ? "font-medium text-primary" : "text-muted-foreground")} aria-live="polite">{status}{broken && savedSrc && !staged ? ". The saved picture cannot be shown here while the page is off." : ""}</p>
          {!disabled && (
            <div className="flex flex-wrap gap-2 pt-0.5">
              <Button type="button" size="sm" variant="outline" onClick={() => input.current?.click()}>{shown || savedSrc ? "Change" : "Upload"} {what}</Button>
              {staged?.kind === "remove" ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => onStage(undefined)}><UndoIcon /> Keep it</Button>
              ) : (shown || (savedSrc && !staged)) ? (
                <Button type="button" size="sm" variant="ghost" onClick={clear}>Remove</Button>
              ) : null}
            </div>
          )}
          <input
            ref={input}
            type="file"
            accept={ALLOWED_IMAGE_TYPES.join(",")}
            className="sr-only"
            tabIndex={-1}
            aria-label={`Choose a ${what} file`}
            data-testid={`file-${kind}`}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void pick(f); }}
          />
        </div>
      </div>
      {err && <p className="text-sm text-destructive" role="alert">{err}</p>}
      {children}
      <ImageCropDialog kind={kind} loaded={loaded} onCancel={release} onConfirm={confirm} />
    </div>
  );
}

