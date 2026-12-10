import { useState } from "react";

/** A stand-in for the Lexical editor: the same props, a plain textarea. The real editor has its own smoke test. */
export function MockEditor(p: any) {
  const [value, setValue] = useState<string>(p.initialMessage ?? "");
  const kind = p.singleLine ? "line" : "body";
  return (
    <div data-testid={`editor-${p.charLimit}`}>
      <textarea
        aria-label={`editor ${kind} ${p.charLimit}`}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          p.onMessageChange?.(e.target.value);
        }}
      />
      {p.previewSubject !== null && p.previewSubject !== undefined && <span data-testid="preview-subject">{p.previewSubject}</span>}
      {p.onAttachmentClick && (
        <button type="button" onClick={p.onAttachmentClick} disabled={p.isUploading}>
          attach-files
        </button>
      )}
      {(p.attachments ?? []).map((a: any, i: number) => (
        <span key={i} data-testid="editor-attachment">
          {a.name}
        </span>
      ))}
      {!p.hideSaveButton && (
        <>
          <button type="button" onClick={() => p.onSave?.(value)}>
            {p.saveLabel ?? "Save Message"}
          </button>
          {p.onClose && (
            <button type="button" onClick={p.onClose}>
              editor-close
            </button>
          )}
        </>
      )}
    </div>
  );
}
