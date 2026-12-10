import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { OnChangePlugin } from "@lexical/react/LexicalOnChangePlugin";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import {
  $getRoot,
  $getSelection,
  $insertNodes,
  $createTextNode,
  TextNode,
  COMMAND_PRIORITY_EDITOR,
  COMMAND_PRIORITY_LOW,
  KEY_ENTER_COMMAND,
  PASTE_COMMAND,
  createCommand,
} from "lexical";

import { Lead } from "@/api/entities";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Loader2,
  Smile,
  Braces,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  FileText,
  Paperclip,
  PenLine,
  Eye,
} from "lucide-react";
import { PersonAvatar } from "@/components/ds/PersonAvatar";
import { cn } from "@/lib/utils";
import { generateGroqResponse } from "@/lib/functions";
import { storage } from "@/api/appwriteClient";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { MessageTemplate } from "@/api/entities";
import { parseMessageParts, pillLabel, renderPreviewText, unknownVariables } from "@/lib/message-tokens";
import { isAcceptedToken } from "@/lib/template-variables";
import { DeckLinkNotice } from "./DeckLinkNotice";
import { useFundingSuite } from "@/hooks/useFundingSuite";

// ── Module-level AI-tag resolution cache ─────────────────────────────────────
// Shared across ALL LexicalMessageEditor instances on the page (InMail body +
// subject + FollowUp modal + Connection dialog). Module scope means the cache
// survives React re-mounts and component unmounts. Without this, every effect
// re-run for a different editor instance triggered a fresh batch of Groq calls
// even though the prompts were identical.
//
// `inFlight` deduplicates concurrent requests for the same prompt — if two
// effects fire at the same time and both want the same prompt, only ONE network
// request goes out; both await the same promise.
const aiTagCache = new Map(); // prompt → resolved string
const aiTagInFlight = new Map(); // prompt → Promise<string>

// ============================================
// CONSTANTS
// ============================================

const mockPreviewLead = {
  name: "John Doe",
  first_name: "John",
  last_name: "Doe",
  occupation: "VP of Marketing",
  headline: "VP of Marketing at Innovate Inc.",
  location: "San Francisco",
  current_company: "Innovate Inc.",
  time_at_current_company: "2 years",
  profile_picture_url: "https://i.pravatar.cc/40?u=lead",
};

const smartTags = {
  Lead: [
    "First Name",
    "Last Name",
    "Full Name",
    "Job Title",
    "Headline",
    "Location",
    "Company Name",
    "Time at Company",
  ],
  Sender: [
    "First Name",
    "Last Name",
    "Full Name",
    "Occupation",
    "Location",
    "Current Company",
    "Time at Company",
  ],
};

const emojis = [
  "👋",
  "😊",
  "🚀",
  "🔥",
  "💡",
  "🎉",
  "🤝",
  "📈",
  "✅",
  "✨",
  "🎯",
  "💼",
  "🌟",
  "💪",
  "🎊",
  "⭐",
];

const generateId = () => Math.random().toString(36).substring(2, 9);
const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ============================================
// COMMANDS
// ============================================

const INSERT_SMART_TAG_COMMAND = createCommand("INSERT_SMART_TAG");
const INSERT_AI_TAG_COMMAND = createCommand("INSERT_AI_TAG");

// ============================================
// CUSTOM NODE: SmartTagNode (extends TextNode)
// Simple approach - just styled text that shows the tag syntax
// ============================================

class SmartTagNode extends TextNode {
  __tag;

  static getType() {
    return "smart-tag";
  }

  static clone(node) {
    return new SmartTagNode(node.__tag, node.__key);
  }

  constructor(tag, key) {
    super(`{{${tag}}}`, key);
    this.__tag = tag;
  }

  createDOM(config) {
    const dom = document.createElement("span");
    // The look (token colours, both themes) lives in index.css under .lexical-smart-tag.
    // A name the sender does not fill in is drawn as an invalid pill (it would be sent as written), never as a normal one.
    const valid = isAcceptedToken(`{{${this.__tag.trim()}}}`);
    dom.className = valid ? "lexical-smart-tag" : "lexical-smart-tag lexical-smart-tag--invalid";
    dom.contentEditable = "false";
    dom.textContent = valid ? pillLabel(this.__tag) : `${pillLabel(this.__tag)} (unknown)`;
    if (!valid) dom.title = `{{${this.__tag.trim()}}} is not a known variable. It would be sent as written.`;
    return dom;
  }

  updateDOM(prevNode, dom, config) {
    return false;
  }

  static importJSON(serializedNode) {
    return new SmartTagNode(serializedNode.tag);
  }

  exportJSON() {
    return {
      ...super.exportJSON(),
      type: "smart-tag",
      tag: this.__tag,
    };
  }

  isToken() {
    return true;
  }
}

function $createSmartTagNode(tag) {
  return new SmartTagNode(tag);
}

// ============================================
// CUSTOM NODE: AITagNode (extends TextNode)
// ============================================

class AITagNode extends TextNode {
  __id;
  __prompt;

  static getType() {
    return "ai-tag";
  }

  static clone(node) {
    return new AITagNode(node.__id, node.__prompt, node.__key);
  }

  constructor(id, prompt = "", key) {
    super(`{{AI:${id}:${prompt}}}`, key);
    this.__id = id;
    this.__prompt = prompt;
  }

  createDOM(config) {
    const dom = document.createElement("span");
    // The look (token colours, both themes) lives in index.css under .lexical-ai-tag.
    dom.className = "lexical-ai-tag";
    dom.contentEditable = "false";
    // Show truncated prompt preview
    const promptPreview = this.__prompt
      ? this.__prompt.length > 25
        ? this.__prompt.substring(0, 25) + "..."
        : this.__prompt
      : "AI";
    dom.textContent = `✨ ${promptPreview}`;
    dom.title = this.__prompt || "AI variation";
    dom.dataset.aiId = this.__id;
    dom.dataset.aiPrompt = this.__prompt || "";
    return dom;
  }

  updateDOM(prevNode, dom, config) {
    return false;
  }

  static importJSON(serializedNode) {
    return new AITagNode(serializedNode.id, serializedNode.prompt);
  }

  exportJSON() {
    return {
      ...super.exportJSON(),
      type: "ai-tag",
      id: this.__id,
      prompt: this.__prompt,
    };
  }

  isToken() {
    return true;
  }
}

function $createAITagNode(id, prompt = "") {
  return new AITagNode(id, prompt);
}

// The nodes for a piece of message text: plain text, a pill for every variable (every spelling AI or a paste can bring is normalised first),
// and an AI variation tag. One reader (lib/message-tokens) for loading, loading a template and pasting.
function $nodesForText(text) {
  return parseMessageParts(text).map((part) => {
    if (part.type === "var") return $createSmartTagNode(part.tag);
    if (part.type === "ai") return $createAITagNode(part.id, part.prompt);
    return $createTextNode(part.text);
  });
}

// ============================================
// PLUGINS
// ============================================

// Plugin to handle tag insertion commands
function TagCommandsPlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    const unregisterSmartTag = editor.registerCommand(
      INSERT_SMART_TAG_COMMAND,
      (payload) => {
        editor.update(() => {
          // When the toolbar dropdown closes it steals focus; fall back to end-of-doc.
          let selection = $getSelection();
          if (!selection) {
            $getRoot().selectEnd();
            selection = $getSelection();
          }
          if (selection) {
            const tagNode = $createSmartTagNode(payload.tag);
            $insertNodes([tagNode]);
          }
        });
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );

    const unregisterAITag = editor.registerCommand(
      INSERT_AI_TAG_COMMAND,
      (payload) => {
        editor.update(() => {
          let selection = $getSelection();
          if (!selection) {
            $getRoot().selectEnd();
            selection = $getSelection();
          }
          if (selection) {
            const tagNode = $createAITagNode(payload.id, payload.prompt);
            $insertNodes([tagNode]);
          }
        });
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );

    return () => {
      unregisterSmartTag();
      unregisterAITag();
    };
  }, [editor]);

  return null;
}


// Pasting text that holds variables (copied from AI, a doc or a template) inserts pills, the same as loading it does.
function PastePillsPlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    return editor.registerCommand(
      PASTE_COMMAND,
      (event) => {
        const text = event?.clipboardData?.getData?.("text/plain");
        if (!text || !text.includes("{")) return false;
        if (!parseMessageParts(text).some((part) => part.type !== "text")) return false;
        event.preventDefault();
        editor.update(() => {
          let selection = $getSelection();
          if (!selection) {
            $getRoot().selectEnd();
            selection = $getSelection();
          }
          if (selection) $insertNodes($nodesForText(text));
        });
        return true;
      },
      COMMAND_PRIORITY_LOW,
    );
  }, [editor]);

  return null;
}
// Plugin to prevent newlines when singleLine is true
function SingleLinePlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    return editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => {
        event.preventDefault();
        return true;
      },
      COMMAND_PRIORITY_LOW
    );
  }, [editor]);

  return null;
}
function AIClickPlugin({ onAITagClick }) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    const rootElement = editor.getRootElement();
    if (!rootElement) return;

    const handleClick = (e) => {
      const target = e.target;
      if (target.classList && target.classList.contains("lexical-ai-tag")) {
        e.preventDefault();
        e.stopPropagation();
        const aiId = target.dataset.aiId;
        const aiPrompt = target.dataset.aiPrompt || "";
        if (aiId && onAITagClick) {
          onAITagClick(aiId, aiPrompt);
        }
      }
    };

    rootElement.addEventListener("click", handleClick);
    return () => rootElement.removeEventListener("click", handleClick);
  }, [editor, onAITagClick]);

  return null;
}

// Plugin to set initial content - parses tags into styled nodes
function InitializePlugin({ initialMessage }) {
  const [editor] = useLexicalComposerContext();
  const initialized = useRef(false);

  useEffect(() => {
    if (initialized.current || !initialMessage) return;
    initialized.current = true;

    editor.update(() => {
      const root = $getRoot();
      if (root.getTextContent()) return;

      const firstChild = root.getFirstChild();
      if (!firstChild) return;

      // Parse the message into text, pills and AI tags
      $nodesForText(initialMessage).forEach((node) => firstChild.append(node));
    });
  }, [editor, initialMessage]);

  return null;
}

// ============================================
// SUB-COMPONENTS
// ============================================

const SmartTagSelector = ({ children, onSelect }) => {
  // the pitch deck link is part of the Funding suite: without it the menu does not offer it
  const { enabled: funding } = useFundingSuite();
  return (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
    <DropdownMenuContent>
      {Object.entries(smartTags).map(([category, tags]) => (
        <React.Fragment key={category}>
          <DropdownMenuSeparator />
          <p className="px-2 py-1.5 text-xs font-semibold text-primary">
            {category}
          </p>
          {tags.map((tag) => (
            <DropdownMenuItem
              key={tag}
              onSelect={() => onSelect(`${category} ${tag}`)}
            >
              {tag}
            </DropdownMenuItem>
          ))}
        </React.Fragment>
      ))}
      {/* the share link of the Raise pitch deck: one private link per lead, made when the message is sent */}
      {funding && (
        <>
          <DropdownMenuSeparator />
          <p className="px-2 py-1.5 text-xs font-semibold text-primary">Pitch deck</p>
          <DropdownMenuItem onSelect={() => onSelect("deck_link")}>Pitch deck link</DropdownMenuItem>
        </>
      )}
    </DropdownMenuContent>
  </DropdownMenu>
  );
};

const AIVariationModal = ({
  open,
  onOpenChange,
  aiVarId,
  prompt,
  onSave,
  onDelete,
}) => {
  const [localPrompt, setLocalPrompt] = useState(prompt || "");

  useEffect(() => {
    if (open) setLocalPrompt(prompt || "");
  }, [open, prompt]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-5 text-primary" />
            {aiVarId ? "Edit AI Variation" : "Create AI Variation"}
          </DialogTitle>
          <DialogDescription>
            Describe what the AI should write at this spot in the message.
          </DialogDescription>
        </DialogHeader>
        <div className="py-4">
          <Textarea
            value={localPrompt}
            onChange={(e) => setLocalPrompt(e.target.value)}
            placeholder="Write a personalized compliment..."
            aria-label="What the AI should write"
            className="min-h-[100px]"
          />
        </div>
        <DialogFooter className="flex justify-between">
          {aiVarId && (
            <Button
              variant="destructive"
              onClick={() => {
                onDelete(aiVarId);
                onOpenChange(false);
              }}
            >
              Delete
            </Button>
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                onSave(aiVarId, localPrompt);
                onOpenChange(false);
              }}
            >
              {aiVarId ? "Update" : "Create"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

// ============================================
// MAIN COMPONENT
// ============================================

export default function LexicalMessageEditor({
  campaign,
  initialMessage = "",
  onSave,
  onClose,
  onMessageChange,
  account,
  charLimit = 300,
  hideSaveButton = false,
  readOnly = false,
  compact = false,
  customToolbarElements = null,
  onAttachmentClick = null,
  isUploading = false,
  attachments = [],
  singleLine = false,
  hidePreview = false,
  previewSubject = null,
  hideTemplates = false,
  /** The message cannot carry files (a connection note): a template that has files says so when it is chosen. */
  templateFilesNote = false,
  onRenderedMessageChange = null,
  ariaLabel = "Message",
  saveLabel = "Save Message",
  label = null,
}) {
  // State
  const [message, setMessage] = useState(initialMessage);
  const [previewLeads, setPreviewLeads] = useState([]);
  const [senderAccount, setSenderAccount] = useState(null);
  const [currentLeadIndex, setCurrentLeadIndex] = useState(0);
  const [renderedMessage, setRenderedMessage] = useState("");
  const [isGeneratingAI, setIsGeneratingAI] = useState(false);
  const [templates, setTemplates] = useState([]);
  const [selectedTemplate, setSelectedTemplate] = useState("");
  // (Module-level cache lives above the component — shared across all editor instances.)
  const abortRef = useRef(null);
  const subjectAbortRef = useRef(null);

  // Sync initialMessage → message state when it changes (e.g. switching messages)
  useEffect(() => {
    setMessage(initialMessage);
    setRenderedMessage(initialMessage);
  }, [initialMessage]);

  // AI Modal state
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [editingAiId, setEditingAiId] = useState(null);
  const [editingAiPrompt, setEditingAiPrompt] = useState("");
  const [pendingNewAiTag, setPendingNewAiTag] = useState(false);

  // Editor ref
  const editorRef = useRef(null);

  // Layout: editor and preview sit side by side when there is room (measured on this editor, not on the screen,
  // because it lives in a page card as well as in dialogs), otherwise a Write / Preview switch.
  const rootRef = useRef(null);
  const [wide, setWide] = useState(true);
  const [pane, setPane] = useState("write");
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const measure = () => setWide(el.getBoundingClientRect().width >= 720 || el.getBoundingClientRect().width === 0);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const unknownVars = useMemo(() => unknownVariables(message), [message]);
  const charCount = message.length;
  const isOverLimit = charLimit && charCount > charLimit;
  const currentLead = previewLeads[currentLeadIndex] || mockPreviewLead;

  // Lexical config - stable
  const initialConfig = useMemo(
    () => ({
      namespace: "MessageEditor",
      nodes: [SmartTagNode, AITagNode],
      onError: (error) => console.error("Lexical error:", error),
      editable: !readOnly,
      theme: {},
    }),
    [readOnly],
  );

  // What the preview fills in: the lead and the sender it shows, with sample values for what is missing. The sender fills in the same variables
  // (lib/message-tokens renderPreviewText mirrors personalize-message.ts), whatever spelling the text uses.
  const fillVariables = useMemo(() => {
    const lead = previewLeads[currentLeadIndex] || mockPreviewLead;
    const sender = senderAccount || account || {};
    const leadSample = {
      firstName: lead?.first_name || "John",
      lastName: lead?.last_name || "Doe",
      fullName: lead?.name || "John Doe",
      occupation: lead?.occupation || "Professional",
      headline: lead?.headline || "Helping companies",
      location: lead?.location || "San Francisco",
      company: lead?.current_company || "ACME Corp",
      timeAtCompany: lead?.time_at_current_company || "2 years",
    };
    const senderSample = {
      firstName: sender?.first_name || "Alex",
      lastName: sender?.last_name || "Morgan",
      fullName: sender?.account_name || "Alex Morgan",
      occupation: sender?.occupation || "Founder",
      location: sender?.location || "New York",
      company: sender?.current_company || "Your company",
      timeAtCompany: sender?.time_at_current_company || "3 years",
    };
    return (text) => renderPreviewText(text, leadSample, senderSample);
  }, [previewLeads, currentLeadIndex, senderAccount, account]);

  // Handlers
  const handleSmartTagInsert = useCallback((tagName) => {
    if (editorRef.current) {
      editorRef.current.dispatchCommand(INSERT_SMART_TAG_COMMAND, {
        tag: tagName,
      });
    }
  }, []);

  const handleEmojiInsert = useCallback((emoji) => {
    if (editorRef.current) {
      editorRef.current.update(() => {
        let selection = $getSelection();
        if (!selection) {
          $getRoot().selectEnd();
          selection = $getSelection();
        }
        if (selection) {
          selection.insertText(emoji);
        }
      });
    }
  }, []);

  const handleCreateAiVariation = useCallback(() => {
    const id = generateId();
    setEditingAiId(id);
    setEditingAiPrompt("");
    setPendingNewAiTag(true);
    setAiModalOpen(true);
  }, []);

  const handleAiTagClick = useCallback((id, prompt) => {
    setEditingAiId(id);
    setEditingAiPrompt(prompt);
    setPendingNewAiTag(false);
    setAiModalOpen(true);
  }, []);

  const handleSaveAiVariation = useCallback(
    (id, newPrompt) => {
      if (pendingNewAiTag && editorRef.current) {
        editorRef.current.dispatchCommand(INSERT_AI_TAG_COMMAND, {
          id,
          prompt: newPrompt,
        });
        setPendingNewAiTag(false);
      } else {
        // Update the editor node directly
        if (editorRef.current) {
          editorRef.current.update(() => {
            const root = $getRoot();

            // Recursive function to find and replace the node
            const traverse = (node) => {
              if (node instanceof AITagNode && node.__id === id) {
                const newNode = $createAITagNode(id, newPrompt);
                node.replace(newNode);
                return true; // Stop if found (assuming IDs are unique)
              }
              if (node.getChildren) {
                const children = node.getChildren();
                for (const child of children) {
                  if (traverse(child)) return true;
                }
              }
              return false;
            };

            const children = root.getChildren();
            for (const child of children) {
              traverse(child);
            }
          });
        }

        // Update state regex
        const regex = new RegExp(
          `\\{\\{AI:${escapeRegExp(id)}:[^}]*\\}\\}`,
          "g",
        );
        const newMessage = message.replace(regex, `{{AI:${id}:${newPrompt}}}`);
        setMessage(newMessage);
        if (onMessageChange) onMessageChange(newMessage);
      }
    },
    [pendingNewAiTag, message, onMessageChange],
  );

  const handleDeleteAiVariation = useCallback(
    (id) => {
      const regex = new RegExp(`\\{\\{AI:${escapeRegExp(id)}:[^}]*\\}\\}`, "g");
      const newMessage = message.replace(regex, "");
      setMessage(newMessage);
      if (onMessageChange) onMessageChange(newMessage);
      setPendingNewAiTag(false);
    },
    [message, onMessageChange],
  );

  // SIMPLE: Just get text content directly
  const handleEditorChange = useCallback(
    (editorState) => {
      editorState.read(() => {
        const root = $getRoot();
        const text = root.getTextContent();
        setMessage(text);
        if (onMessageChange) onMessageChange(text);
      });
    },
    [onMessageChange],
  );

  // Load templates
  useEffect(() => {
    MessageTemplate.filter({}, "-$createdAt")
      .then(setTemplates)
      .catch(() => setTemplates([]));
  }, []);

  // Handle template selection - load template content into editor
  const handleTemplateSelect = useCallback(
    (templateId) => {
      setSelectedTemplate(templateId);

      if (templateId === "none" || !templateId) {
        return; // Don't clear the editor
      }

      const template = templates.find((t) => t.id === templateId);
      if (template && template.message && editorRef.current) {
        // Update the editor content
        editorRef.current.update(() => {
          const root = $getRoot();
          // Get the first child (paragraph) and clear its content
          const firstChild = root.getFirstChild();
          if (!firstChild) return;

          firstChild.clear();

          // text, pills and AI tags: append to firstChild (paragraph), not root
          $nodesForText(template.message).forEach((node) => firstChild.append(node));
        });

        // Also update the message state
        setMessage(template.message);
        if (onMessageChange) onMessageChange(template.message);
      }
    },
    [templates, onMessageChange],
  );

  // Load preview leads
  useEffect(() => {
    if (account) setSenderAccount(account);

    if (campaign && campaign.id !== "mock-campaign") {
      Lead.filter({ campaign_id: campaign.id }, "-$createdAt", 10)
        .then((leads) => setPreviewLeads(leads || []))
        .catch(() => setPreviewLeads([]));
    } else {
      setPreviewLeads([mockPreviewLead]);
    }
  }, [campaign, account]);

  // Render AI tags by calling Groq for each unique prompt, with module-level
  // caching + in-flight dedup so subject + body panes share results, re-renders
  // don't refetch, and concurrent callers share one network request per prompt.
  // Returns the interpolated string with AI tags replaced (or kept literal if no
  // prompt is set / no value was generated yet — the loader spinner covers that).
  const resolveAiTags = useCallback(async (text, signal) => {
    const aiRegex = /\{\{AI:([^:]+):([^}]*)\}\}/g;
    const matches = [...text.matchAll(aiRegex)];
    if (!matches.length) return text;
    let out = text;
    for (const match of matches) {
      if (signal?.aborted) return out;
      const prompt = (match[2] || "").trim();
      if (!prompt) {
        out = out.replace(match[0], "[AI generated text]");
        continue;
      }
      let value = aiTagCache.get(prompt);
      if (value !== undefined) {
        out = out.replace(match[0], value || "…");
        continue;
      }
      // Dedup: if another effect is already fetching this prompt, await the same promise.
      let p = aiTagInFlight.get(prompt);
      if (!p) {
        p = (async () => {
          try {
            const res = await generateGroqResponse({ prompt });
            const v =
              (typeof res?.generatedText === "string" && res.generatedText.trim()) ||
              (typeof res?.text === "string" && res.text.trim()) ||
              (typeof res?.data?.generatedText === "string" && res.data.generatedText.trim()) ||
              "";
            aiTagCache.set(prompt, v);
            return v;
          } catch {
            return "";
          } finally {
            aiTagInFlight.delete(prompt);
          }
        })();
        aiTagInFlight.set(prompt, p);
      }
      value = await p;
      if (signal?.aborted) return out;
      out = out.replace(match[0], value || "…");
    }
    return out;
  }, []);

  // Generate preview - just replace tags, show exact same text structure
  useEffect(() => {
    // Cancel any in-flight request from a previous keystroke before starting a new run.
    if (abortRef.current) abortRef.current.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    const generatePreview = async () => {
      if (ac.signal.aborted) return;
      setIsGeneratingAI(true);
      // Fill in the variables
      let interpolated = fillVariables(message);

      // Process AI tags via shared resolver (1.5s debounce to give users time to
      // finish typing; abort signal cancels in-flight requests on next keystroke).
      interpolated = await resolveAiTags(interpolated, ac.signal);

      if (!ac.signal.aborted) {
        setRenderedMessage(interpolated);
        if (onRenderedMessageChange) onRenderedMessageChange(interpolated);
        setIsGeneratingAI(false);
      }
    };

    const timeout = setTimeout(generatePreview, 1500);
    return () => {
      ac.abort();
      clearTimeout(timeout);
    };
  }, [message, fillVariables, onRenderedMessageChange, resolveAiTags]);

  // Resolve the subject line the same way (so AI tags render real text, not "[AI Variation]").
  // Its own abort handle: sharing the message effect's made this effect cancel the body preview on every mount, so
  // variables were never filled in until the first keystroke.
  const [renderedSubject, setRenderedSubject] = useState("");
  useEffect(() => {
    if (subjectAbortRef.current) subjectAbortRef.current.abort();
    const ac = new AbortController();
    subjectAbortRef.current = ac;

    const run = async () => {
      if (ac.signal.aborted) return;
      if (!previewSubject) {
        setRenderedSubject("");
        return;
      }
      let interpolated = fillVariables(previewSubject);
      interpolated = await resolveAiTags(interpolated, ac.signal);
      if (!ac.signal.aborted) setRenderedSubject(interpolated);
    };
    const timeout = setTimeout(run, 1500);
    return () => {
      ac.abort();
      clearTimeout(timeout);
    };
  }, [previewSubject, fillVariables, resolveAiTags]);

  const handleSave = useCallback(async () => {
    if (onSave) await onSave(message);
  }, [message, onSave]);

  // Plugin to get editor reference
  function EditorRefPlugin() {
    const [editor] = useLexicalComposerContext();
    useEffect(() => {
      editorRef.current = editor;
    }, [editor]);
    return null;
  }

  const leadName =
    currentLead?.name ||
    [currentLead?.first_name, currentLead?.last_name].filter(Boolean).join(" ") ||
    "this lead";
  const usingSample = currentLead === mockPreviewLead;
  const overBy = isOverLimit ? charCount - charLimit : 0;
  const fill = charLimit ? Math.min(100, Math.round((charCount / charLimit) * 100)) : 0;
  const showEditor = wide || hidePreview || pane === "write";
  const showPreview = !hidePreview && (wide || pane === "preview");
  const quickTags = [
    ["First name", "Lead First Name"],
    ["Last name", "Lead Last Name"],
    ["Company", "Lead Company Name"],
    ["Job title", "Lead Job Title"],
    ["My first name", "Sender First Name"],
  ];
  const stepLead = (delta) =>
    setCurrentLeadIndex((i) => (i + delta + previewLeads.length) % previewLeads.length);

  return (
    <div ref={rootRef} className={cn("flex h-full flex-col", compact ? "gap-3" : "gap-4")}>
      {/* Template picker */}
      {!hideTemplates && templates.length > 0 && (
        <div className="flex items-center gap-2">
          <FileText className="size-4 text-muted-foreground" aria-hidden />
          <Select value={selectedTemplate} onValueChange={handleTemplateSelect}>
            <SelectTrigger className="h-11 w-full max-w-xs sm:h-9" aria-label="Load a template">
              <SelectValue placeholder="Select template..." />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No template</SelectItem>
              {templates.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {templateFilesNote && !hideTemplates && (templates.find((t) => t.id === selectedTemplate)?.attachments ?? []).length > 0 && (
        <p role="status" className="text-xs text-warning-fg" data-testid="template-files-note">
          This template has attached files. A connection note can only contain text, so the files are not used here.
        </p>
      )}

      {/* Write / Preview switch, only when the two cannot sit side by side */}
      {!wide && !hidePreview && (
        <div role="tablist" aria-label="Editor view" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
          {[
            ["write", "Write", PenLine],
            ["preview", "Preview", Eye],
          ].map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={pane === id}
              onClick={() => setPane(id)}
              className={cn(
                "flex h-10 items-center justify-center gap-2 rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                pane === id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-4" aria-hidden /> {label}
            </button>
          ))}
        </div>
      )}

      <div className={cn("flex flex-1 items-stretch", compact ? "gap-3" : "gap-5")}>
        {/* Editor column */}
        <div className={cn("min-w-0 flex-1 flex-col", showEditor ? "flex" : "hidden")}>
          {label && <div className="mb-2 text-sm font-medium text-foreground">{label}</div>}
          <div className="flex flex-1 flex-col overflow-hidden rounded-xl border bg-background shadow-sm transition-shadow focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30 motion-reduce:transition-none">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center gap-1 border-b bg-muted/40 px-2 py-1.5">
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="ghost" size="sm" disabled={readOnly} className="h-9 gap-1.5 px-2.5 sm:h-8">
                    <Smile className="size-4" aria-hidden /> Emoji
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-2">
                  <div className="grid grid-cols-8 gap-1">
                    {emojis.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => handleEmojiInsert(emoji)}
                        aria-label={`Insert ${emoji}`}
                        className="flex size-9 items-center justify-center rounded text-xl hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>

              <SmartTagSelector onSelect={handleSmartTagInsert}>
                <Button variant="ghost" size="sm" disabled={readOnly} className="h-9 gap-1.5 px-2.5 sm:h-8">
                  <Braces className="size-4" aria-hidden /> Insert variable
                </Button>
              </SmartTagSelector>

              <Button variant="ghost" size="sm" onClick={handleCreateAiVariation} disabled={readOnly} className="h-9 gap-1.5 px-2.5 sm:h-8">
                <Sparkles className="size-4 text-primary" aria-hidden /> AI variation
              </Button>

              {onAttachmentClick && (
                <Button variant="ghost" size="sm" onClick={onAttachmentClick} disabled={readOnly || isUploading} className="h-9 gap-1.5 px-2.5 sm:h-8">
                  {isUploading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Paperclip className="size-4" aria-hidden />}
                  Attach
                </Button>
              )}

              {customToolbarElements && <>{customToolbarElements}</>}
            </div>

            <LexicalComposer initialConfig={initialConfig}>
              <div
                className={cn(
                  "relative bg-background",
                  singleLine ? "h-11" : compact ? "h-[180px]" : "min-h-[180px] flex-1 sm:min-h-[200px]",
                )}
              >
                <PlainTextPlugin
                  contentEditable={
                    <ContentEditable
                      aria-label={ariaLabel}
                      className={`absolute inset-0 p-3 text-sm leading-6 outline-none ${singleLine ? "overflow-hidden whitespace-nowrap leading-[1.75rem]" : "overflow-y-auto overflow-x-hidden"}`}
                      style={singleLine ? {} : { whiteSpace: "pre-wrap" }}
                    />
                  }
                  placeholder={
                    <div className="pointer-events-none absolute left-3 top-3 z-10 text-sm leading-6 text-muted-foreground">
                      {singleLine ? "Write the subject..." : "Write your message. Use variables to personalise it."}
                    </div>
                  }
                  ErrorBoundary={LexicalErrorBoundary}
                />
                <OnChangePlugin onChange={handleEditorChange} />
                <HistoryPlugin />
                <TagCommandsPlugin />
                <PastePillsPlugin />
                <InitializePlugin initialMessage={initialMessage} />
                <AIClickPlugin onAITagClick={handleAiTagClick} />
                <EditorRefPlugin />
                {singleLine && <SingleLinePlugin />}
              </div>
            </LexicalComposer>

            {unknownVars.length > 0 && (
              <div role="alert" className="border-t bg-warning-bg px-3 py-2 text-xs leading-5 text-warning-fg">
                {unknownVars.length === 1
                  ? `${unknownVars[0]} is not a known variable, so it would be sent as written.`
                  : `${unknownVars.join(", ")} are not known variables, so they would be sent as written.`}{" "}
                Pick a variable from Insert variable instead.
              </div>
            )}

            <DeckLinkNotice texts={[message]} />

            {/* Footer: quick variables on the left, the counter on the right */}
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t bg-muted/30 px-3 py-2">
              {!singleLine ? (
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Quick variables">
                  {quickTags.map(([label, tag]) => (
                    <button
                      key={tag}
                      type="button"
                      disabled={readOnly}
                      onClick={() => handleSmartTagInsert(tag)}
                      className="inline-flex h-8 items-center rounded-full border bg-background px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none"
                    >
                      + {label}
                    </button>
                  ))}
                </div>
              ) : (
                <span />
              )}
              <div className="ml-auto flex items-center gap-2">
                {charLimit ? (
                  <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
                    <span className={cn("block h-full rounded-full", isOverLimit ? "bg-danger" : "bg-primary/70")} style={{ width: `${isOverLimit ? 100 : fill}%` }} />
                  </span>
                ) : null}
                <span className={cn("text-xs tabular-nums", isOverLimit ? "font-semibold text-danger-fg" : "text-muted-foreground")}>
                  {charCount}
                  {charLimit ? ` / ${charLimit}` : ""}
                </span>
                {isOverLimit && (
                  <span role="alert" className="text-xs font-medium text-danger-fg">
                    {overBy} over the limit
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Preview column */}
        {!hidePreview && (
          <section aria-label="Live preview" className={cn("min-w-0 flex-1 flex-col", showPreview ? "flex" : "hidden", wide && !compact && "border-l pl-5")}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                Preview
                {isGeneratingAI && <Loader2 className="size-3 animate-spin text-muted-foreground" aria-label="Updating the preview" />}
              </div>
              {previewLeads.length > 1 && (
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Button type="button" variant="ghost" size="icon" className="size-8" onClick={() => stepLead(-1)} aria-label="Previous lead">
                    <ChevronLeft className="size-4" aria-hidden />
                  </Button>
                  <span className="tabular-nums">
                    Lead {currentLeadIndex + 1} of {previewLeads.length}
                  </span>
                  <Button type="button" variant="ghost" size="icon" className="size-8" onClick={() => stepLead(1)} aria-label="Next lead">
                    <ChevronRight className="size-4" aria-hidden />
                  </Button>
                </div>
              )}
            </div>

            <div className={cn("flex flex-1 flex-col overflow-hidden rounded-xl border bg-muted/30", compact ? "min-h-[180px]" : "min-h-[200px]")}>
              {/* Sender */}
              <div className="flex items-center gap-3 border-b bg-background/60 px-4 py-3">
                <PersonAvatar name={senderAccount?.account_name || "Sender"} src={senderAccount?.profile_picture_url} className="size-10" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold leading-5">{senderAccount?.account_name || "Sender name"}</p>
                  <p className="text-xs text-muted-foreground">Now</p>
                </div>
              </div>

              <div className="flex-1 space-y-3 overflow-y-auto p-4">
                {previewSubject !== null && (
                  <p className="text-sm font-semibold text-foreground">{renderedSubject || previewSubject || "Subject"}</p>
                )}
                <div className="max-w-[92%] rounded-2xl rounded-tl-md border bg-background px-3.5 py-2.5 text-sm leading-6 text-foreground shadow-sm">
                  <span className="whitespace-pre-wrap break-words">
                    {renderedMessage || message || <span className="text-muted-foreground">Your message appears here.</span>}
                  </span>
                </div>

                {/* Attachments */}
                {attachments && attachments.length > 0 && (
                  <div className="grid max-w-[92%] grid-cols-1 gap-2">
                    {attachments.map((file, idx) => {
                      const isImage = file.mimeType?.startsWith("image/");
                      return (
                        <div key={idx} className="overflow-hidden rounded-xl border bg-background">
                          {isImage ? (
                            <div className="flex max-h-[300px] min-h-[100px] items-center justify-center overflow-hidden bg-muted/40">
                              <img
                                src={storage.getFilePreview(file.bucketId, file.fileId, 800, 800).href}
                                alt={file.name}
                                className="size-full object-contain"
                              />
                            </div>
                          ) : (
                            <div className="flex items-center gap-3 p-3">
                              <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted">
                                <FileText className="size-5 text-muted-foreground" aria-hidden />
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium">{file.name}</p>
                                <p className="text-xs uppercase text-muted-foreground">{file.mimeType?.split("/")[1] || "file"}</p>
                              </div>
                            </div>
                          )}
                          {isImage && (
                            <div className="border-t px-3 py-1.5">
                              <span className="block truncate text-xs text-muted-foreground">{file.name}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {usingSample
                ? "Shown with sample details. Variables are filled in with each lead's own details."
                : `Shown with details from ${leadName}. Variables are filled in with each lead's own details.`}
            </p>
          </section>
        )}
      </div>

      {/* Save */}
      {!hideSaveButton && (
        <div className="flex flex-col-reverse items-stretch justify-end gap-2 border-t pt-3 sm:flex-row sm:items-center">
          {onClose && (
            <Button type="button" variant="ghost" onClick={onClose} className="h-11 sm:h-9">
              Cancel
            </Button>
          )}
          <Button onClick={handleSave} disabled={isOverLimit} className="h-11 sm:h-9">
            {saveLabel}
          </Button>
        </div>
      )}

      {/* AI Modal */}
      <AIVariationModal
        open={aiModalOpen}
        onOpenChange={setAiModalOpen}
        aiVarId={editingAiId}
        prompt={editingAiPrompt}
        onSave={handleSaveAiVariation}
        onDelete={handleDeleteAiVariation}
      />
    </div>
  );
}
