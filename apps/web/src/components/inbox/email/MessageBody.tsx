"use client";

import { useEffect, useRef, useState } from "react";
import { ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { messageFrameDoc } from "@/lib/email-inbox";
import type { EmailMessage } from "@/lib/api/email-inbox-api";

/**
 * The body of one message. HTML was sanitised by the server and is shown in an iframe that cannot run scripts (no allow-scripts) under a
 * CSP that blocks all remote content; remote images stay blocked until the person presses "Load images" for this message.
 */
export function MessageBody({ message }: { message: EmailMessage }) {
  const [loadImages, setLoadImages] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(80);
  const html = message.body_html;

  useEffect(() => setLoadImages(false), [message.id]);

  const measure = () => {
    const doc = frame.current?.contentDocument;
    if (doc?.documentElement) setHeight(Math.min(Math.max(doc.documentElement.scrollHeight + 4, 40), 6000));
  };

  if (!html) {
    return <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">{message.body_text || <span className="text-muted-foreground">No text in this message.</span>}</div>;
  }
  return (
    <div className="space-y-2">
      {message.remote_images > 0 && !loadImages && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <ImageIcon className="size-3.5 shrink-0" />
          <span>
            {message.remote_images === 1 ? "1 remote image" : `${message.remote_images} remote images`} blocked
            {message.trackers_removed > 0 ? `, ${message.trackers_removed} tracking ${message.trackers_removed === 1 ? "pixel" : "pixels"} removed` : ""}.
          </span>
          <Button type="button" variant="outline" size="sm" className="ml-auto h-7" onClick={() => setLoadImages(true)}>
            Load images
          </Button>
        </div>
      )}
      <iframe
        ref={frame}
        title={`Message from ${message.from.name || message.from.address}`}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={messageFrameDoc(html, loadImages)}
        onLoad={measure}
        style={{ height }}
        className="block w-full rounded-md border bg-white"
      />
    </div>
  );
}
