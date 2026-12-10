"use client";

/**
 * Preview of one file in a side sheet. PDFs and images show inline through a short-lived signed link (the bucket is
 * private); every file with extracted text also gets a Text tab. The signed link is requested only while the sheet is
 * open and is not cached for longer than its lifetime.
 */

import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Download, FolderInput, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { timeAgo } from "@/components/posts/post-model";
import { SOURCE_LABEL, fileKind, formatSize, isInlinePreviewable } from "@/components/files/file-model";
import { filesApi, type WorkspaceFile } from "@/lib/api/files-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { queryKeys } from "@/lib/query";

interface Props {
  file: WorkspaceFile | null;
  onOpenChange: (open: boolean) => void;
  uploaderName: string | null;
  folderName: string | null;
  canWrite: boolean;
  canDelete: boolean;
  onDownload: (f: WorkspaceFile) => void;
  onRename: (f: WorkspaceFile) => void;
  onMove: (f: WorkspaceFile) => void;
  onDelete: (f: WorkspaceFile) => void;
}

function TextPanel({ file }: { file: WorkspaceFile }) {
  const { workspaceId } = useWorkspace();
  const ready = file.extracted_text_status === "done";
  const q = useQuery({
    queryKey: [...queryKeys.files.all(workspaceId), "text", file.id, file.updated_at],
    queryFn: ({ signal }) => filesApi.text(file.id, 20000, signal),
    enabled: ready,
  });
  if (!ready) {
    const msg =
      file.extracted_text_status === "unsupported"
        ? "This file has no text to show."
        : file.extracted_text_status === "failed"
          ? "The text of this file could not be read."
          : "The text is still being read. Check back in a moment.";
    return <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{msg}</p>;
  }
  if (q.isLoading) return <Skeleton className="h-64 w-full" />;
  if (q.isError) return <p className="text-sm text-red-600 dark:text-red-400">The text could not be loaded.</p>;
  return (
    <div className="space-y-2">
      <div className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/30 p-4 text-sm leading-relaxed [overflow-wrap:anywhere]">
        {q.data?.text || "No text found."}
      </div>
      {q.data?.truncated && <p className="text-xs text-muted-foreground">Showing the first part of the text.</p>}
    </div>
  );
}

function InlinePreview({ file }: { file: WorkspaceFile }) {
  const kind = fileKind(file);
  const q = useQuery({
    queryKey: ["files-signed-url", file.id, "inline"],
    queryFn: () => filesApi.url(file.id, "inline"),
    staleTime: 3 * 60_000,
    gcTime: 4 * 60_000,
  });
  if (q.isLoading) return <Skeleton className="h-[55vh] w-full" />;
  if (q.isError || !q.data)
    return (
      <p className="flex items-center gap-2 rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
        <AlertCircle className="size-4 shrink-0" /> The preview could not be loaded. You can still download the file.
      </p>
    );
  return kind === "pdf" ? (
    <iframe title={file.name} src={q.data.url} className="h-[60vh] w-full rounded-lg border bg-background" />
  ) : (
    <div className="flex max-h-[60vh] items-center justify-center overflow-auto rounded-lg border bg-muted/30 p-2">
      <img src={q.data.url} alt={file.name} className="max-h-[56vh] max-w-full rounded object-contain" />
    </div>
  );
}

export function FilePreviewSheet({ file, onOpenChange, uploaderName, folderName, canWrite, canDelete, onDownload, onRename, onMove, onDelete }: Props) {
  const inline = file ? isInlinePreviewable(fileKind(file)) : false;
  return (
    <Sheet open={!!file} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-xl">
        {file && (
          <>
            <SheetHeader className="space-y-1 pr-6 text-left">
              <SheetTitle className="break-words text-lg [overflow-wrap:anywhere]">{file.name}</SheetTitle>
              <SheetDescription>
                {formatSize(file.size_bytes)} · {SOURCE_LABEL[file.source]}
                {uploaderName ? ` · ${uploaderName}` : ""} · {timeAgo(file.created_at)}
                {folderName ? ` · in ${folderName}` : ""}
              </SheetDescription>
            </SheetHeader>

            <div className="flex flex-wrap gap-2">
              <Button onClick={() => onDownload(file)}>
                <Download /> Download
              </Button>
              {canWrite && (
                <>
                  <Button variant="outline" onClick={() => onRename(file)}>
                    <Pencil /> Rename
                  </Button>
                  <Button variant="outline" onClick={() => onMove(file)}>
                    <FolderInput /> Move
                  </Button>
                </>
              )}
              {canDelete && (
                <Button variant="outline" className="text-red-600 hover:text-red-600 dark:text-red-400" onClick={() => onDelete(file)}>
                  <Trash2 /> Delete
                </Button>
              )}
            </div>

            {inline ? (
              <Tabs defaultValue="preview" className="min-w-0">
                <TabsList>
                  <TabsTrigger value="preview">Preview</TabsTrigger>
                  <TabsTrigger value="text">Text</TabsTrigger>
                </TabsList>
                <TabsContent value="preview">
                  <InlinePreview file={file} />
                </TabsContent>
                <TabsContent value="text">
                  <TextPanel file={file} />
                </TabsContent>
              </Tabs>
            ) : (
              <TextPanel file={file} />
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
