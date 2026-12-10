"use client";

/**
 * Images on a post: pick, upload, show, remove. Each image uploads to R2 as soon as it is picked
 * (POST /api/v1/posts/images, the route the MCP connector uses too), so saving only sends the file ids.
 * An image already on an edited post shows from the storage download route.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  MAX_POST_IMAGE_BYTES,
  MAX_POST_IMAGES,
  POST_IMAGE_TYPES,
  postImageUrl,
  uploadPostImageJson,
} from "@/lib/api/feed-api";

export interface ComposeImage {
  /** Stable React key; the file id once uploaded. */
  key: string;
  /** The R2 file id, set once the upload is done. */
  id: string | null;
  name: string;
  /** A blob: URL for a new pick, the download URL for one already on the post. */
  preview: string;
  status: "uploading" | "ready" | "error";
  error?: string;
}

const ACCEPT = POST_IMAGE_TYPES.join(",");
const MB = 1024 * 1024;

/** Why this file cannot be a post image, or null. */
export function postImageProblem(file: { name: string; type: string; size: number }): string | null {
  if (!(POST_IMAGE_TYPES as readonly string[]).includes(file.type)) return `${file.name}: only PNG, JPEG, GIF and WebP images can go on a post`;
  if (file.size > MAX_POST_IMAGE_BYTES) return `${file.name} is ${(file.size / MB).toFixed(1)} MB. An image can be at most ${MAX_POST_IMAGE_BYTES / MB} MB`;
  return null;
}

const revoke = (img: ComposeImage) => {
  if (img.preview.startsWith("blob:")) URL.revokeObjectURL(img.preview);
};

/** The images state for one compose session. */
export function usePostImages(workspaceId: string) {
  const [images, setImages] = useState<ComposeImage[]>([]);
  const live = useRef<ComposeImage[]>([]);
  live.current = images;

  // Blob previews are freed when the dialog unmounts.
  useEffect(() => () => live.current.forEach(revoke), []);

  /** Start over: no images (create) or the post's own (edit). */
  const reset = useCallback(
    (fileIds: string[] | null | undefined) => {
      live.current.forEach(revoke);
      setImages(
        (fileIds ?? []).map((id) => ({ key: id, id, name: id, preview: postImageUrl(id, workspaceId), status: "ready" as const })),
      );
    },
    [workspaceId],
  );

  const add = useCallback(
    (files: File[]) => {
      const room = MAX_POST_IMAGES - live.current.length;
      if (room <= 0) {
        toast.error(`A post can have at most ${MAX_POST_IMAGES} images`);
        return;
      }
      const ok: File[] = [];
      for (const f of files) {
        const problem = postImageProblem(f);
        if (problem) toast.error(problem);
        else ok.push(f);
      }
      if (ok.length > room) toast.error(`A post can have at most ${MAX_POST_IMAGES} images. Added the first ${room}.`);
      const picked = ok.slice(0, room).map((file) => ({
        file,
        img: {
          key: `new-${crypto.randomUUID()}`,
          id: null,
          name: file.name,
          preview: URL.createObjectURL(file),
          status: "uploading" as const,
        },
      }));
      if (!picked.length) return;
      setImages((cur) => [...cur, ...picked.map((p) => p.img)]);
      for (const { file, img } of picked) {
        uploadPostImageJson(file, workspaceId).then(({ id, error }) => {
          setImages((cur) =>
            cur.map((x) =>
              x.key !== img.key
                ? x
                : id
                  ? { ...x, id, status: "ready" }
                  : { ...x, status: "error", error: error?.message ?? "Upload failed" },
            ),
          );
          if (!id) toast.error(`${file.name} did not upload: ${error?.message ?? "Upload failed"}`);
        });
      }
    },
    [workspaceId],
  );

  const remove = useCallback((key: string) => {
    setImages((cur) => {
      const gone = cur.find((x) => x.key === key);
      if (gone) revoke(gone);
      return cur.filter((x) => x.key !== key);
    });
  }, []);

  return {
    images,
    reset,
    add,
    remove,
    uploading: images.some((x) => x.status === "uploading"),
    failed: images.some((x) => x.status === "error"),
    /** The file ids to save, in the order shown. */
    fileIds: images.filter((x) => x.status === "ready" && x.id).map((x) => x.id as string),
  };
}

interface PostImagesFieldProps {
  images: ComposeImage[];
  onAdd: (files: File[]) => void;
  onRemove: (key: string) => void;
  disabled?: boolean;
  className?: string;
}

/** A row of thumbnails with an "Add images" tile. Files can also be dropped on the row. */
export function PostImagesField({ images, onAdd, onRemove, disabled, className }: PostImagesFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const full = images.length >= MAX_POST_IMAGES;

  return (
    <div
      className={cn("flex flex-wrap items-center gap-2", over && "rounded-md bg-primary/5 outline-dashed outline-1 outline-primary/40", className)}
      onDragOver={(e) => {
        if (disabled || full || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (disabled || full) return;
        e.preventDefault();
        onAdd(Array.from(e.dataTransfer.files));
      }}
    >
      {images.map((img) => (
        <div
          key={img.key}
          className={cn(
            "group relative size-16 shrink-0 overflow-hidden rounded-md border bg-muted",
            img.status === "error" && "border-destructive",
          )}
          title={img.status === "error" ? img.error : img.name}
        >
          <img
            src={img.preview}
            alt={img.name}
            className={cn("size-full object-cover", img.status === "uploading" && "opacity-50")}
            onError={(e) => {
              e.currentTarget.style.display = "none";
            }}
          />
          {img.status === "uploading" && (
            <span className="absolute inset-0 grid place-items-center" aria-label="Uploading">
              <Loader2 className="size-4 animate-spin text-foreground/70" />
            </span>
          )}
          {img.status === "error" && (
            <span className="absolute inset-0 grid place-items-center bg-background/70" aria-label="Upload failed">
              <TriangleAlert className="size-4 text-destructive" />
            </span>
          )}
          <button
            type="button"
            onClick={() => onRemove(img.key)}
            disabled={disabled}
            aria-label={`Remove ${img.name}`}
            className="absolute right-0.5 top-0.5 grid size-5 place-items-center rounded-full bg-background/90 text-foreground shadow-sm ring-1 ring-border transition-opacity hover:bg-background disabled:opacity-50 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
          >
            <X className="size-3" />
          </button>
        </div>
      ))}

      {!full && (
        <button
          type="button"
          onClick={() => input.current?.click()}
          disabled={disabled}
          className={cn(
            "flex h-16 shrink-0 items-center gap-2 rounded-md border border-dashed border-input px-4 text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:bg-muted/50 hover:text-foreground disabled:pointer-events-none disabled:opacity-50",
            images.length > 0 && "w-16 justify-center px-0",
          )}
          aria-label="Add images"
        >
          <ImagePlus className="size-4" />
          {images.length === 0 && <span>Add images</span>}
        </button>
      )}

      <span className="text-xs text-muted-foreground">
        {images.length === 0
          ? `Up to ${MAX_POST_IMAGES}. PNG, JPEG, GIF or WebP, ${MAX_POST_IMAGE_BYTES / MB} MB each.`
          : `${images.length} / ${MAX_POST_IMAGES}`}
      </span>

      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) onAdd(files);
        }}
      />
    </div>
  );
}
