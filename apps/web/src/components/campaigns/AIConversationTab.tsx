"use client";

import { useState, useEffect, useRef } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  FileText,
  Upload,
  Loader2,
  X,
  CheckCircle2,
  Save,
  AlertCircle,
} from "lucide-react";
import { toast } from "sonner";
import { campaignsApi } from "@/lib/api/campaigns-api";
import { sopApi } from "@/lib/api/sop-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import {
  stageFile,
  getStagedFile,
  clearStagedFile,
  type StagedSOPFile,
} from "@/lib/sop-staging";
import type { Campaign } from "./CampaignHeader";

interface AIConversationTabProps {
  campaign: Campaign;
  setCampaign?: (c: Campaign | ((prev: Campaign) => Campaign)) => void;
  account?: any;
  onUpdate?: () => void;
}

export default function AIConversationTab({
  campaign,
  setCampaign,
}: AIConversationTabProps) {
  const { workspaceId } = useWorkspace();
  // workspaceId is `string | null` from the context; the backend expects a
  // concrete string when present. Coerce so TypeScript narrows correctly.
  const wsId = (workspaceId ?? "") as string;
  // Local Campaign type in CampaignHeader is narrow; the api-server returns
  // a richer object. Cast to `any` at the boundary so we can read/write the
  // AI conversation fields without redeclaring every Campaign column.
  const c = campaign as any;

  // Form state lives on the campaign object in the parent, not in this tab. It was tab-local, so switching
  // tabs (the tab unmounts) or pressing Start / Save Changes in the parent dropped everything typed here and
  // the campaign went live with the old AI settings. Typing writes straight into `campaign`; Save Settings
  // persists it, and the parent's Save / Start send it too.
  const patchCampaign = (patch: Record<string, unknown>) =>
    setCampaign?.((prev) => ({ ...(prev as any), ...patch }) as Campaign);
  const enableAIConversation = !!c?.enable_ai_conversation;
  const setEnableAIConversation = (v: boolean) => patchCampaign({ enable_ai_conversation: v });
  const goal: string = c?.ai_conversation_goal || "build_relationship";
  const setGoal = (v: string) => patchCampaign({ ai_conversation_goal: v });
  const maxExchanges: number = c?.ai_conversation_max_exchanges ?? 5;
  const setMaxExchanges = (v: number) => patchCampaign({ ai_conversation_max_exchanges: v });
  const systemInstructions: string = c?.ai_conversation_system_instructions || "";
  const setSystemInstructions = (v: string) => patchCampaign({ ai_conversation_system_instructions: v });

  // After a save, take only the fields this tab owns from the server's copy. Replacing the whole campaign
  // reverted unsaved edits made on other tabs (schedule, account, templates).
  const AI_FIELDS = [
    "enable_ai_conversation",
    "ai_conversation_goal",
    "ai_conversation_max_exchanges",
    "ai_conversation_system_instructions",
    "ai_conversation_sop_document_id",
  ];
  const mergeAiFields = (saved: any) =>
    setCampaign?.((prev) => {
      const next: any = { ...(prev as any) };
      for (const f of AI_FIELDS) if (saved && f in saved) next[f] = saved[f];
      return next as Campaign;
    });

  // SOP upload state — split into two concerns:
  //   - `committedDoc`: what's currently persisted on the campaign row.
  //   - `stagedFile`:   what the user has picked but NOT yet committed.
  //
  // The split matters because Save Settings is the commit point. Picking
  // a file only writes to IndexedDB; no R2 upload, no Vectorize indexing
  // happens until the user clicks Save.
  const [isSaving, setIsSaving] = useState(false);
  const [committingSop, setCommittingSop] = useState(false);
  const [committedDoc, setCommittedDoc] = useState<{
    $id: string;
    name: string;
    size: number;
  } | null>(null);
  const [loadingDocument, setLoadingDocument] = useState(false);
  const [stagedFile, setStagedFile] = useState<StagedSOPFile | null>(null);

  // Re-sync form state when the parent loads a different campaign
  const lastCampaignIdRef = useRef(c?.id);

  // On campaign switch OR initial mount, hydrate:
  //   - committedDoc from the campaign row's sop document id
  //   - stagedFile from IndexedDB (so a pending upload survives a refresh)
  useEffect(() => {
    if (c?.id !== lastCampaignIdRef.current) {
      lastCampaignIdRef.current = c?.id;

      // Hydrate staged file from IndexedDB for the new campaign id
      if (c?.id) {
        getStagedFile(c.id)
          .then((entry) => setStagedFile(entry))
          .catch((err) =>
            console.warn("Failed to hydrate staged SOP file:", err),
          );
      } else {
        setStagedFile(null);
      }
    }
  }, [c?.id, c]);

  // The effect above only runs when the campaign id CHANGES, so on a fresh mount (returning from another
  // tab, or a refresh) a staged file stayed in IndexedDB but vanished from the screen and was never uploaded.
  useEffect(() => {
    if (!c?.id) return;
    let cancelled = false;
    getStagedFile(c.id)
      .then((entry) => { if (!cancelled) setStagedFile(entry); })
      .catch((err) => console.warn("Failed to hydrate staged SOP file:", err));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Whenever the committed SOP doc id changes on the campaign row, refetch
  // its display metadata (filename, size) for the "Indexed and ready" card.
  // We track the last-loaded id so that uploading-then-bubbling-up doesn't
  // trigger a redundant fetch.
  const lastLoadedDocIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const docId = c?.ai_conversation_sop_document_id;
    if (!docId) {
      setCommittedDoc(null);
      lastLoadedDocIdRef.current = undefined;
      return;
    }
    if (docId === lastLoadedDocIdRef.current) return;
    lastLoadedDocIdRef.current = docId;

    let cancelled = false;
    setLoadingDocument(true);
    // The PDF is not kept after indexing, so the details come from the database, not from the file.
    sopApi
      .info(docId)
      .then(async ({ data, notFound }) => {
        if (cancelled) return;
        if (notFound) {
          // Stale id — clear it on the campaign
          await campaignsApi.update(c.id, {
            workspace_id: wsId,
            aiConversationSopDocumentId: undefined as any,
          });
          setCommittedDoc(null);
          return;
        }
        if (!data) return;
        setCommittedDoc({
          $id: docId,
          name: data.name,
          size: data.size_bytes,
        });
      })
      .catch((err) => {
        if (!cancelled) console.error("Failed to load SOP document:", err);
      })
      .finally(() => {
        if (!cancelled) setLoadingDocument(false);
      });

    return () => {
      cancelled = true;
    };
  }, [c?.ai_conversation_sop_document_id, c?.id, wsId]);

  // Guard against losing a staged file on tab close. The browser will show
  // its native "Leave site?" confirm when the user tries to close/refresh.
  useEffect(() => {
    if (!stagedFile) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Required for Chrome to show the prompt
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [stagedFile]);

  // Save Settings is now the atomic commit point: it persists the 4 settings
  // fields AND, if there's a staged file, uploads+indexes it to R2/Vectorize
  // and writes the resulting document id back to the campaign row.
  const handleSaveSettings = async () => {
    if (!c?.id || !wsId) return;
    setIsSaving(true);
    let uploadedFileId: string | null = null;

    try {
      // ── Step 1: persist the settings fields first so a SOP commit failure
      // doesn't roll back settings changes the user definitely wanted.
      const settingsResult = await campaignsApi.update(c.id, {
        workspace_id: wsId,
        enableAiConversation: enableAIConversation,
        aiConversationGoal: goal,
        aiConversationMaxExchanges: maxExchanges,
        aiConversationSystemInstructions: systemInstructions,
      });
      if (settingsResult.error || !settingsResult.data) {
        throw new Error(settingsResult.error?.message || "Save failed");
      }
      mergeAiFields(settingsResult.data);

      // ── Step 2: if there's a staged file, upload+index+persist it.
      if (stagedFile) {
        setCommittingSop(true);
        try {
          // 2a. If a committed doc exists, delete it first so we don't leak
          //     orphaned vectors or R2 objects.
          const previousDocId = c.ai_conversation_sop_document_id;
          if (previousDocId) {
            try {
              await sopApi.delete({
                fileId: previousDocId,
                deleteStorage: true,
              });
            } catch (err) {
              console.warn("Failed to clear old SOP before upload:", err);
              // Non-fatal — proceed, but log so we can investigate.
            }
          }

          // 2b. Upload the staged blob to R2. We reconstructed the Blob as a
          //     File (with the original name) so the api-server's signed PUT
          //     signs the right content-type and the upserted object key
          //     matches the eventual /sop/index file_id.
          const fileToUpload = new File(
            [stagedFile.blob],
            stagedFile.name,
            { type: stagedFile.type || "application/pdf" },
          );
          const { data: upload, error: uploadError } = await sopApi.uploadPDF(
            fileToUpload,
          );
          if (uploadError || !upload) {
            throw new Error(uploadError?.message || "Upload failed");
          }
          uploadedFileId = upload.$id;

          // 2c. Trigger RAG indexing (chunk + embed + Vectorize).
          const { data: idx, error: idxError } = await sopApi.index({
            fileId: upload.$id,
            fileName: stagedFile.name,
            bucketId: upload.bucketId,
            userId: c.user_id,
            campaignId: c.id,
            workspaceId: wsId,
          });
          if (idxError || !idx?.success) {
            throw new Error(
              idxError?.message || idx?.error || "Indexing failed",
            );
          }

          // 2d. Persist the document id on the campaign.
          const persistResult = await campaignsApi.update(c.id, {
            workspace_id: wsId,
            aiConversationSopDocumentId: upload.$id,
          });
          if (persistResult.error || !persistResult.data) {
            throw new Error(
              persistResult.error?.message || "Failed to persist document id",
            );
          }
          mergeAiFields(persistResult.data);
          setCommittedDoc({
            $id: upload.$id,
            name: stagedFile.name,
            size: stagedFile.size,
          });
          lastLoadedDocIdRef.current = upload.$id;

          // 2e. Clear the staged file from IndexedDB.
          await clearStagedFile(c.id);
          setStagedFile(null);

          toast.success("Document indexed successfully", {
            description: `Indexed with ${
              idx.chunks_indexed ?? idx.chunks ?? 0
            } chunks.`,
          });
        } catch (sopErr: any) {
          // Roll back the R2 upload if it succeeded but anything after failed.
          if (uploadedFileId) {
            try {
              await sopApi.delete({
                fileId: uploadedFileId,
                deleteStorage: true,
              });
            } catch (cleanupErr) {
              console.error("Failed to cleanup uploaded file:", cleanupErr);
            }
          }
          // Keep the staged file in IndexedDB so the user can retry Save.
          toast.error("SOP upload failed", {
            description:
              sopErr?.message ||
              "Settings were saved, but the document could not be processed. Try saving again.",
          });
        }
      } else {
        // No staged file — settings-only save.
        toast.success("Settings saved", {
          description: "AI Conversation settings have been updated.",
        });
      }
    } catch (err: any) {
      console.error("Failed to save AI Conversation settings:", err);
      toast.error("Failed to save settings", {
        description: err?.message || "An error occurred while saving.",
      });
    } finally {
      setIsSaving(false);
      setCommittingSop(false);
    }
  };

  // Picking a file now only stages it locally — IndexedDB + local UI state.
  // No R2 PUT, no /sop/index call. The actual upload happens on Save Settings.
  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Always clear the input value so the same file can be re-picked
    event.target.value = "";
    if (!file || !c?.id || !wsId) return;

    if (file.type !== "application/pdf") {
      toast.error("Invalid file type", {
        description: "Only PDF files are supported",
      });
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error("File too large", {
        description: "PDF must be less than 10MB",
      });
      return;
    }

    try {
      await stageFile(c.id, file);
      // Re-read the entry so we get the canonical stagedAt timestamp.
      const entry = await getStagedFile(c.id);
      setStagedFile(entry);

      const replacing = !!committedDoc;
      toast.success(
        replacing ? "Pending upload staged" : "File staged for upload",
        {
          description: replacing
            ? "Click Save Settings to replace the current SOP document."
            : "Click Save Settings to upload and index this document.",
        },
      );
    } catch (err: any) {
      console.error("Failed to stage SOP file:", err);
      toast.error("Could not stage file", {
        description: err?.message || "Failed to save the file locally.",
      });
    }
  };

  // Remove the staged file without committing. Clears IndexedDB entry and
  // local UI state. Does NOT touch R2 or Vectorize.
  const handleRemoveStaged = async () => {
    if (!c?.id) return;
    try {
      await clearStagedFile(c.id);
      setStagedFile(null);
      toast.success("Pending upload discarded");
    } catch (err: any) {
      console.error("Failed to discard staged SOP file:", err);
      toast.error("Could not discard staged file", {
        description: err?.message || "Unknown error",
      });
    }
  };

  const handleDeleteDocument = async () => {
    const docId = c?.ai_conversation_sop_document_id;
    if (!docId || !c?.id || !wsId) return;
    try {
      const { error: delError } = await sopApi.delete({
        fileId: docId,
        deleteStorage: true,
      });
      if (delError) throw new Error(delError.message);

      const { data: updated, error: saveError } = await campaignsApi.update(
        c.id,
        { workspace_id: wsId, aiConversationSopDocumentId: null as any },
      );
      if (saveError || !updated) {
        throw new Error(saveError?.message || "Failed to clear document id");
      }
      mergeAiFields(updated);
      setCommittedDoc(null);
      lastLoadedDocIdRef.current = undefined;

      toast.success("Document deleted", {
        description: "SOP document and its vectors have been removed.",
      });
    } catch (err: any) {
      console.error("SOP delete failed:", err);
      toast.error("Failed to delete document", {
        description: err?.message || "An error occurred while deleting.",
      });
    }
  };

  return (
    <div className="mt-6 space-y-6 sm:mt-8">
      <Card className="shadow-none">
        <CardHeader>
          <CardTitle>AI Conversation Manager</CardTitle>
          <CardDescription>
            Enable AI-powered automatic responses to incoming messages from
            leads.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">

          {/* Enable Toggle */}
          <div className="flex items-center justify-between gap-4 rounded-lg border bg-muted/30 p-4">
            <div className="space-y-0.5">
              <Label htmlFor="enable-ai" className="text-sm font-medium">Enable AI Conversation</Label>
              <p className="text-sm text-muted-foreground">
                Automatically respond to incoming messages using AI
              </p>
            </div>
            <Switch
              id="enable-ai"
              checked={enableAIConversation}
              onCheckedChange={setEnableAIConversation}
            />
          </div>

          {enableAIConversation && (
            <>
              <div className="grid gap-6 md:grid-cols-2">
              {/* Goal */}
              <div className="space-y-2">
                <Label htmlFor="goal">Campaign Goal</Label>
                <Select value={goal} onValueChange={setGoal}>
                  <SelectTrigger id="goal" className="h-11 sm:h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="schedule_meeting">
                      Schedule Meeting
                    </SelectItem>
                    <SelectItem value="get_info">Get Information</SelectItem>
                    <SelectItem value="qualify_lead">Qualify Lead</SelectItem>
                    <SelectItem value="build_relationship">
                      Build Relationship
                    </SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Define the primary goal for AI responses
                </p>
              </div>

              {/* Max Exchanges */}
              <div className="space-y-2">
                <Label htmlFor="max-exchanges">Maximum Exchanges</Label>
                <Input
                  id="max-exchanges"
                  type="number"
                  min="1"
                  max="20"
                  className="h-11 sm:h-9"
                  value={maxExchanges}
                  onChange={(e) =>
                    setMaxExchanges(parseInt(e.target.value, 10) || 5)
                  }
                />
                <p className="text-xs text-muted-foreground">
                  Maximum number of AI responses per lead (1-20)
                </p>
              </div>
              </div>

              {/* System Instructions */}
              <div className="space-y-2">
                <Label htmlFor="instructions">System Instructions</Label>
                <Textarea
                  id="instructions"
                  value={systemInstructions}
                  onChange={(e) => setSystemInstructions(e.target.value)}
                  placeholder="Define how the AI should respond (e.g., be friendly, professional, ask specific questions...)"
                  rows={4}
                />
                <p className="text-xs text-muted-foreground">
                  Custom instructions to guide AI behavior
                </p>
              </div>

              {/* SOP Document (RAG) */}
              <div className="space-y-3 pt-4 border-t border-border">
                <div className="space-y-2">
                  <Label>SOP Document (RAG)</Label>
                  <p className="text-xs text-muted-foreground">
                    Upload a Standard Operating Procedure document to provide
                    context for AI responses. The AI will automatically retrieve
                    relevant sections based on conversation context. Files are
                    staged locally. Click <strong>Save Settings</strong> below
                    to upload and index.
                  </p>
                </div>

                {/* Loading the committed doc's display metadata */}
                {loadingDocument && !committedDoc && (
                  <div className="flex items-center justify-center p-8 text-muted-foreground">
                    <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                    Loading document...
                  </div>
                )}

                {/* Committed (indexed) document card — green/checked */}
                {committedDoc && (
                  <div className="p-4 rounded-lg border border-border bg-muted/50">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="flex items-start gap-3 flex-1 min-w-0">
                        <FileText className="w-5 h-5 mt-0.5 flex-shrink-0 text-primary" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">
                            {committedDoc.name}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {(committedDoc.size / 1024).toFixed(1)} KB
                          </p>
                          <div className="flex items-center gap-2 mt-1">
                            <CheckCircle2 className="w-4 h-4 text-success" />
                            <span className="text-xs text-success-fg">
                              Indexed and ready
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            document
                              .getElementById("sop-replace-upload")
                              ?.click()
                          }
                          disabled={isSaving || committingSop}
                        >
                          {stagedFile ? "Replace again" : "Replace"}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={handleDeleteDocument}
                          disabled={isSaving || committingSop}
                          title="Delete the current SOP document" aria-label="Delete the current SOP document"
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>
                    <input
                      id="sop-replace-upload"
                      type="file"
                      accept=".pdf"
                      className="hidden"
                      onChange={handleFileUpload}
                    />
                  </div>
                )}

                {/* Pending (staged but not yet saved) document card — amber */}
                {stagedFile && (
                  <div className="p-4 rounded-lg border border-warning/40 bg-warning-bg">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="flex items-start gap-3 flex-1 min-w-0">
                        <AlertCircle className="w-5 h-5 mt-0.5 flex-shrink-0 text-warning-fg" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">
                            {stagedFile.name}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {(stagedFile.size / 1024).toFixed(1)} KB · staged{" "}
                            {new Date(stagedFile.stagedAt).toLocaleTimeString()}
                          </p>
                          <div className="flex items-center gap-2 mt-1">
                            <AlertCircle className="w-4 h-4 text-warning-fg" />
                            <span className="text-xs text-warning-fg">
                              Pending: click Save Settings to upload &amp; index
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            document.getElementById("sop-upload")?.click()
                          }
                          disabled={isSaving || committingSop}
                        >
                          Replace
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={handleRemoveStaged}
                          disabled={isSaving || committingSop}
                          title="Discard the staged file" aria-label="Discard the staged file"
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Empty state — dropzone (only when nothing committed AND nothing staged) */}
                {!committedDoc && !stagedFile && !loadingDocument && (
                  <div className="rounded-lg border-2 border-dashed border-border p-6 text-center transition-colors hover:border-primary/50 motion-reduce:transition-none sm:p-8">
                    <FileText className="mx-auto mb-4 size-10 text-muted-foreground" aria-hidden />
                    <p className="text-sm font-medium mb-2">
                      No SOP document uploaded
                    </p>
                    <p className="text-xs text-muted-foreground mb-4">
                      Upload a PDF document to enable RAG (Retrieval Augmented
                      Generation)
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        document.getElementById("sop-upload")?.click()
                      }
                      disabled={isSaving || committingSop}
                    >
                      <>
                        <Upload className="w-4 h-4 mr-2" />
                        Upload PDF
                      </>
                    </Button>
                  </div>
                )}

                {/* Shared hidden file input — both empty + replace routes use it */}
                <input
                  id="sop-upload"
                  type="file"
                  accept=".pdf"
                  className="hidden"
                  onChange={handleFileUpload}
                />
              </div>
            </>
          )}

          {/* Save Settings */}
          <div className="border-t border-border pt-4">
            <Button
              className="h-11 w-full sm:h-9 sm:w-auto"
              onClick={handleSaveSettings}
              disabled={isSaving || committingSop}
              variant={stagedFile ? "default" : "outline"}
            >
              {isSaving ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  {committingSop
                    ? "Uploading & indexing SOP…"
                    : "Saving settings…"}
                </>
              ) : (
                <>
                  <Save className="w-4 h-4 mr-2" />
                  {stagedFile
                    ? "Save Settings & Upload SOP"
                    : "Save Settings"}
                </>
              )}
            </Button>
            {stagedFile && (
              <p className="mt-2 text-xs text-muted-foreground">
                Your staged PDF will be uploaded to your file storage and indexed
                for RAG when you save.
              </p>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}