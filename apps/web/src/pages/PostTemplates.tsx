"use client";

import { postDisplayText } from "@/components/posts/post-model";
import { useState, useEffect } from "react";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import CharacterCount from "@tiptap/extension-character-count";
import Placeholder from "@tiptap/extension-placeholder";
import {
  listPostTemplates,
  createPostTemplate,
  updatePostTemplate,
  deletePostTemplate,
  type PostTemplate,
  type PostTemplateType,
  type Tone,
} from "@/lib/api/post-templates-api";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageLoader } from "@/components/PageLoader";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Plus,
  Edit,
  Trash2,
  Eye,
  Loader2,
  FileText,
  Sparkles,
  TrendingUp,
  Search,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const TEMPLATE_TYPES: { value: PostTemplateType; label: string; desc: string }[] = [
  { value: "default", label: "Default", desc: "General purpose post" },
  { value: "opinion", label: "Opinion", desc: "Share your perspective" },
  { value: "news", label: "News", desc: "Commentary on current events" },
  { value: "howto", label: "How-To", desc: "Tutorial or step-by-step guide" },
  { value: "listicle", label: "Listicle", desc: "Numbered list format" },
  { value: "question", label: "Question", desc: "Engage with a question" },
  { value: "custom", label: "Custom", desc: "Fully custom format" },
];

const TONES: { value: Tone; label: string }[] = [
  { value: "professional", label: "Professional" },
  { value: "casual", label: "Casual" },
  { value: "authoritative", label: "Authoritative" },
  { value: "friendly", label: "Friendly" },
  { value: "humorous", label: "Humorous" },
];

const TYPE_BADGE: Record<string, string> = {
  default: "bg-gray-500/10 text-gray-600 border-gray-500/20",
  opinion: "bg-purple-500/10 text-purple-600 border-purple-500/20",
  news: "bg-blue-500/10 text-blue-600 border-blue-500/20",
  howto: "bg-green-500/10 text-green-600 border-green-500/20",
  listicle: "bg-amber-500/10 text-amber-600 border-amber-500/20",
  question: "bg-cyan-500/10 text-cyan-600 border-cyan-500/20",
  custom: "bg-pink-500/10 text-pink-600 border-pink-500/20",
};

const TONE_BADGE: Record<string, string> = {
  professional: "bg-blue-500/10 text-blue-600 border-blue-500/20",
  casual: "bg-green-500/10 text-green-600 border-green-500/20",
  authoritative: "bg-red-500/10 text-red-600 border-red-500/20",
  friendly: "bg-amber-500/10 text-amber-600 border-amber-500/20",
  humorous: "bg-pink-500/10 text-pink-600 border-pink-500/20",
};

// ---------------------------------------------------------------------------
// Template form dialog
// ---------------------------------------------------------------------------

interface FormData {
  name: string;
  description: string;
  template_type: PostTemplateType;
  template_text: string;
  tone: Tone;
  max_length: number;
  include_hashtags: boolean;
  include_emoji: boolean;
  default_hashtags: string;
}

const DEFAULT_FORM: FormData = {
  name: "",
  description: "",
  template_type: "default",
  template_text: "",
  tone: "professional",
  max_length: 3000,
  include_hashtags: true,
  include_emoji: false,
  default_hashtags: "",
};

function populateForm(t: PostTemplate): FormData {
  let hashtags = "";
  try {
    const arr = JSON.parse(t.default_hashtags ?? "[]");
    hashtags = Array.isArray(arr) ? arr.join(", ") : "";
  } catch { /* */ }
  return {
    name: t.name,
    description: t.description ?? "",
    template_type: t.template_type,
    template_text: t.template_text,
    tone: t.tone,
    max_length: t.max_length,
    include_hashtags: t.include_hashtags === 1,
    include_emoji: t.include_emoji === 1,
    default_hashtags: hashtags,
  };
}

interface TemplateFormDialogProps {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  editing?: PostTemplate | null;
  workspaceId: string;
  onSaved: () => void;
}

function TemplateFormDialog({ open, onOpenChange, editing, workspaceId, onSaved }: TemplateFormDialogProps) {
  const [form, setForm] = useState<FormData>(DEFAULT_FORM);
  const [loading, setLoading] = useState(false);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ hardBreak: { keepMarks: false } }),
      CharacterCount.configure({ limit: form.max_length }),
      Placeholder.configure({ placeholder: "Write your post template... Use {topic} as a variable for the trend title." }),
    ],
    content: editing?.template_text ?? "",
    editorProps: {
      attributes: {
        class: "prose prose-sm max-w-none focus:outline-none min-h-[200px] p-4 text-sm leading-relaxed",
      },
    },
  });

  useEffect(() => {
    if (open) {
      if (editing) {
        const f = populateForm(editing);
        setForm(f);
        setTimeout(() => {
          editor?.commands.setContent(editing.template_text);
        }, 50);
      } else {
        setForm(DEFAULT_FORM);
        setTimeout(() => {
          editor?.commands.clearContent();
        }, 50);
      }
    }
  }, [open, editing, editor]);

  const content = editor?.getText() ?? form.template_text;

  const handleSubmit = async () => {
    if (!form.name.trim()) { toast.error("Name is required"); return; }
    const templateText = editor?.getHTML() ?? "";
    if (!templateText || templateText === "<p></p>") { toast.error("Template text is required"); return; }
    setLoading(true);
    try {
      const hashtags = form.default_hashtags
        .split(",")
        .map(s => s.trim())
        .filter(Boolean);
      if (editing) {
        await updatePostTemplate({
          id: editing.id,
          workspace_id: workspaceId,
          name: form.name,
          description: form.description || undefined,
          template_type: form.template_type,
          template_text: templateText,
          tone: form.tone,
          max_length: form.max_length,
          include_hashtags: form.include_hashtags,
          include_emoji: form.include_emoji,
          default_hashtags: hashtags.length > 0 ? hashtags : undefined,
        });
        toast.success("Template updated");
      } else {
        await createPostTemplate({
          workspace_id: workspaceId,
          name: form.name,
          description: form.description || undefined,
          template_type: form.template_type,
          template_text: templateText,
          tone: form.tone,
          max_length: form.max_length,
          include_hashtags: form.include_hashtags,
          include_emoji: form.include_emoji,
          default_hashtags: hashtags.length > 0 ? hashtags : undefined,
        });
        toast.success("Template created");
      }
      onSaved();
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setLoading(false);
    }
  };

  const charCount = content.length;
  const charLimit = form.max_length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit Post Template" : "Create Post Template"}</DialogTitle>
          <DialogDescription>
            {editing
              ? "Update this template's configuration."
              : "Create a reusable template for AI-generated LinkedIn posts."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          {/* Name */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="pt-name">Name *</Label>
              <Input
                id="pt-name"
                placeholder="Tech News Template"
                value={form.name}
                onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Type</Label>
              <Select value={form.template_type} onValueChange={v => setForm(f => ({ ...f, template_type: v as PostTemplateType }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TEMPLATE_TYPES.map(t => (
                    <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Description */}
          <div className="space-y-1.5">
            <Label htmlFor="pt-desc">Description</Label>
            <Input
              id="pt-desc"
              placeholder="Use for breaking tech news and industry updates"
              value={form.description}
              onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
            />
          </div>

          {/* Tone + max length */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Tone</Label>
              <Select value={form.tone} onValueChange={v => setForm(f => ({ ...f, tone: v as Tone }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TONES.map(t => (
                    <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pt-maxlen">Max length</Label>
              <Input
                id="pt-maxlen"
                type="number"
                min={280}
                max={10000}
                value={form.max_length}
                onChange={e => setForm(f => ({ ...f, max_length: Number(e.target.value) }))}
              />
            </div>
          </div>

          {/* Template text */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label>Template Text *</Label>
              <span className={`text-xs font-mono ${charCount > charLimit ? "text-red-500" : "text-muted-foreground"}`}>
                {charCount}/{charLimit}
              </span>
            </div>
            <div className="rounded-lg border overflow-hidden">
              <EditorContent editor={editor} />
            </div>
            <p className="text-xs text-muted-foreground">
              Use {"{topic}"} as a variable for the trend title, {"{summary}"} for the topic summary.
            </p>
          </div>

          {/* Options */}
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
              <Switch
                id="pt-hashtags"
                checked={form.include_hashtags}
                onCheckedChange={v => setForm(f => ({ ...f, include_hashtags: v }))}
              />
              <Label htmlFor="pt-hashtags" className="text-sm cursor-pointer">Include hashtags</Label>
            </div>
            <div className="flex items-center gap-2">
              <Switch
                id="pt-emoji"
                checked={form.include_emoji}
                onCheckedChange={v => setForm(f => ({ ...f, include_emoji: v }))}
              />
              <Label htmlFor="pt-emoji" className="text-sm cursor-pointer">Include emoji</Label>
            </div>
          </div>

          {/* Default hashtags */}
          {form.include_hashtags && (
            <div className="space-y-1.5">
              <Label htmlFor="pt-tags">Default hashtags</Label>
              <Input
                id="pt-tags"
                placeholder="#AI, #startup, #technology"
                value={form.default_hashtags}
                onChange={e => setForm(f => ({ ...f, default_hashtags: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">Comma-separated. These will be appended to generated posts.</p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={loading}>
            {loading && <Loader2 className="size-4 mr-2 animate-spin" />}
            {editing ? "Save Changes" : "Create Template"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function PostTemplatesPage() {
  const { workspaceId } = useWorkspace();
  const [templates, setTemplates] = useState<PostTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<PostTemplateType | "all">("all");
  // `editingTemplate` is the template being edited (null = a new one); `formOpen` is whether the dialog shows.
  const [editingTemplate, setEditingTemplateState] = useState<PostTemplate | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const openTemplateForm = (template: PostTemplate | null) => {
    setEditingTemplateState(template);
    setFormOpen(true);
  };
  const [deleteTarget, setDeleteTarget] = useState<PostTemplate | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [previewTemplate, setPreviewTemplate] = useState<PostTemplate | null>(null);

  const load = async () => {
    if (!workspaceId) return;
    setLoading(true);
    try {
      const data = await listPostTemplates(workspaceId);
      setTemplates(data);
    } catch {
      toast.error("Failed to load templates");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [workspaceId]);

  const filtered = templates.filter(t => {
    const matchSearch = t.name.toLowerCase().includes(search.toLowerCase()) ||
      (t.description ?? "").toLowerCase().includes(search.toLowerCase());
    const matchType = typeFilter === "all" || t.template_type === typeFilter;
    return matchSearch && matchType;
  });

  const avgEngagement = templates.length > 0
    ? (templates.reduce((acc, t) => acc + parseFloat(t.avg_engagement ?? "0"), 0) / templates.length).toFixed(2)
    : "0.00";

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deletePostTemplate(deleteTarget.id, workspaceId!);
      toast.success("Template deleted");
      await load();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  return (
    <div className="flex flex-col gap-6 p-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Post Templates</h1>
          <p className="text-sm text-muted-foreground">
            Reusable templates for AI-generated LinkedIn posts.
          </p>
        </div>
        <Button onClick={() => openTemplateForm(null)}>
          <Plus className="size-4 mr-2" />
          New Template
        </Button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-4">
        <Card className="p-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-muted-foreground">Templates</p>
              <p className="text-2xl font-bold mt-0.5">{templates.length}</p>
            </div>
            <FileText className="size-6 text-muted-foreground/50" />
          </div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-muted-foreground">Total Uses</p>
              <p className="text-2xl font-bold mt-0.5">
                {templates.reduce((acc, t) => acc + t.use_count, 0).toLocaleString()}
              </p>
            </div>
            <TrendingUp className="size-6 text-muted-foreground/50" />
          </div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-muted-foreground">Avg Engagement</p>
              <p className="text-2xl font-bold mt-0.5">{avgEngagement}</p>
            </div>
            <Sparkles className="size-6 text-muted-foreground/50" />
          </div>
        </Card>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <Tabs value={typeFilter} onValueChange={v => setTypeFilter(v as typeof typeFilter)}>
          <TabsList>
            <TabsTrigger value="all">All</TabsTrigger>
            {TEMPLATE_TYPES.map(t => (
              <TabsTrigger key={t.value} value={t.value}>{t.label}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="relative flex-1 max-w-sm ml-auto">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            placeholder="Search templates..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
      </div>

      {/* Table */}
      {loading ? (
        <PageLoader size="section" />
      ) : filtered.length === 0 ? (
        <Card className="p-12 text-center">
          <FileText className="size-10 mx-auto text-muted-foreground/40 mb-3" />
          <p className="font-medium">No templates found</p>
          <p className="text-sm text-muted-foreground mt-1 mb-4">
            Create your first post template to guide AI generation.
          </p>
          <Button onClick={() => openTemplateForm(null)}>
            <Plus className="size-4 mr-2" />
            Create Your First Template
          </Button>
        </Card>
      ) : (
        <div className="rounded-lg border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Tone</TableHead>
                <TableHead>Uses</TableHead>
                <TableHead>Avg Engagement</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(t => (
                <TableRow key={t.id}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <FileText className="size-4 text-muted-foreground shrink-0" />
                      <div>
                        <p className="font-medium text-sm">{t.name}</p>
                        {t.description && (
                          <p className="text-xs text-muted-foreground line-clamp-1">{t.description}</p>
                        )}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${TYPE_BADGE[t.template_type] ?? ""}`}>
                      {t.template_type}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${TONE_BADGE[t.tone] ?? ""}`}>
                      {t.tone}
                    </span>
                  </TableCell>
                  <TableCell className="font-mono text-sm">{t.use_count.toLocaleString()}</TableCell>
                  <TableCell className="font-mono text-sm">{parseFloat(t.avg_engagement ?? "0").toFixed(2)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {t.created_at ? new Date(t.created_at).toLocaleDateString() : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setPreviewTemplate(t)} title="Preview">
                        <Eye className="size-3.5" />
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => openTemplateForm(t)} title="Edit">
                        <Edit className="size-3.5" />
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setDeleteTarget(t)} title="Delete">
                        <Trash2 className="size-3.5 text-red-500" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Dialogs */}
      <TemplateFormDialog
        open={formOpen}
        onOpenChange={o => { if (!o) { setFormOpen(false); setEditingTemplateState(null); } }}
        editing={editingTemplate}
        workspaceId={workspaceId!}
        onSaved={load}
      />

      {deleteTarget && (
        <AlertDialog open={!!deleteTarget} onOpenChange={o => { if (!o) setDeleteTarget(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete &ldquo;{deleteTarget.name}&rdquo;?</AlertDialogTitle>
              <AlertDialogDescription>
                This template will be permanently deleted. This action cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => setDeleteTarget(null)}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive hover:bg-destructive/90"
                onClick={handleDelete}
                disabled={deleting}
              >
                {deleting ? <Loader2 className="size-4 mr-2 animate-spin" /> : <Trash2 className="size-4 mr-2" />}
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {previewTemplate && (
        <Dialog open={!!previewTemplate} onOpenChange={o => { if (!o) setPreviewTemplate(null); }}>
          <DialogContent className="max-w-xl">
            <DialogHeader>
              <DialogTitle>{previewTemplate.name}</DialogTitle>
              <DialogDescription>
                {previewTemplate.description ?? "No description"}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${TYPE_BADGE[previewTemplate.template_type]}`}>
                  {previewTemplate.template_type}
                </span>
                <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${TONE_BADGE[previewTemplate.tone]}`}>
                  {previewTemplate.tone}
                </span>
                {previewTemplate.include_hashtags === 1 && (
                  <span className="text-xs text-muted-foreground">#hashtags</span>
                )}
                {previewTemplate.include_emoji === 1 && (
                  <span className="text-xs text-muted-foreground">emoji</span>
                )}
              </div>
              <div className="rounded-lg border p-4 bg-muted/30 text-sm whitespace-pre-wrap break-words">
                {postDisplayText(previewTemplate.template_text)}
              </div>
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Used {previewTemplate.use_count} times</span>
                <span>Avg engagement: {parseFloat(previewTemplate.avg_engagement).toFixed(2)}</span>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
