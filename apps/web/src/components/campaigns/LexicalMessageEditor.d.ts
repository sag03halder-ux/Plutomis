import type { ReactNode } from "react";

export interface MessageAttachment {
  bucketId: string;
  fileId: string;
  name: string;
  mimeType: string;
}

export interface LexicalMessageEditorProps {
  campaign?: Record<string, any>;
  initialMessage?: string;
  onSave?: (message: string) => void | Promise<void>;
  onClose?: () => void;
  onMessageChange?: (message: string) => void;
  account?: Record<string, any> | null;
  charLimit?: number;
  hideSaveButton?: boolean;
  readOnly?: boolean;
  compact?: boolean;
  customToolbarElements?: ReactNode;
  onAttachmentClick?: (() => void) | null;
  isUploading?: boolean;
  attachments?: MessageAttachment[];
  singleLine?: boolean;
  hidePreview?: boolean;
  previewSubject?: string | null;
  hideTemplates?: boolean;
  /** The message cannot carry files (a connection note): a template that has files says so when it is chosen. */
  templateFilesNote?: boolean;
  onRenderedMessageChange?: ((rendered: string) => void) | null;
  /** The accessible name of the writing area. */
  ariaLabel?: string;
  /** The label of the editor's own save button. */
  saveLabel?: string;
  /** A visible heading above the writing area. None by default; the host usually has its own. */
  label?: string | null;
}

export default function LexicalMessageEditor(props: LexicalMessageEditorProps): JSX.Element;
