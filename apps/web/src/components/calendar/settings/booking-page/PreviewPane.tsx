import { useEffect, useRef, useState } from "react";
import { MonitorIcon, SmartphoneIcon } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { BookingPagePreview } from "@/components/booking-public/BookingPagePreview";
import type { PublicMeetingType, PublicPage } from "@/lib/api/booking-public-api";

export type PreviewDevice = "phone" | "desktop";

const PHONE = { w: 390, h: 800, maxFrame: 290 };
const DESKTOP = { w: 1280, h: 860 };

function useWidth(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(480);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setW(Math.round(el.getBoundingClientRect().width) || 480);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** The live preview: the real public page component fed with the unsaved form, shown at phone or desktop size. It is a picture, nothing in it can be clicked. */
export function PreviewPane({ page, meetingTypes, apiBase, url, device, onDevice }: { page: PublicPage["page"]; meetingTypes: PublicMeetingType[]; apiBase: string; url: string; device: PreviewDevice; onDevice: (d: PreviewDevice) => void }) {
  const [ref, width] = useWidth();
  const block = (e: React.SyntheticEvent) => {
    if ((e.target as Element).closest("a,button,[role=button],[role=radio],label,input,select,textarea")) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const phone = device === "phone";
  const logical = phone ? PHONE : DESKTOP;
  const outerW = Math.max(120, phone ? Math.min(width - 24, PHONE.maxFrame) : width - 24);
  const innerW = outerW - (phone ? 10 : 2);
  const scale = innerW / logical.w;
  const viewH = Math.round(logical.h * scale);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium" id="bp-preview-title">Live preview</p>
        <ToggleGroup type="single" value={device} onValueChange={(v) => v && onDevice(v as PreviewDevice)} variant="outline" size="sm" aria-label="Preview device">
          <ToggleGroupItem value="phone" aria-label="Phone preview" className="gap-1.5 px-2.5"><SmartphoneIcon className="size-4" /> Phone</ToggleGroupItem>
          <ToggleGroupItem value="desktop" aria-label="Desktop preview" className="gap-1.5 px-2.5"><MonitorIcon className="size-4" /> Desktop</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div ref={ref} className="flex justify-center rounded-2xl bg-muted/50 p-3 ring-1 ring-border" role="group" aria-labelledby="bp-preview-title" data-testid="preview-pane">
        <div style={{ width: outerW }}>
          <div className={phone ? "overflow-hidden rounded-[1.75rem] border-[5px] border-foreground/80 bg-background shadow-md" : "overflow-hidden rounded-xl border bg-background shadow-md"}>
            {!phone && (
              <div className="flex items-center gap-2 border-b bg-muted/70 px-3 py-1.5" aria-hidden>
                <span className="flex gap-1"><i className="size-2 rounded-full bg-foreground/20" /><i className="size-2 rounded-full bg-foreground/20" /><i className="size-2 rounded-full bg-foreground/20" /></span>
                <span className="min-w-0 flex-1 truncate rounded bg-background px-2 py-0.5 text-[10px] text-muted-foreground">{url.replace(/^https?:\/\//, "")}</span>
              </div>
            )}
            <div className="overflow-hidden" style={{ height: viewH }} onClickCapture={block} onSubmitCapture={(e) => e.preventDefault()}>
              <div className="origin-top-left overflow-y-auto overflow-x-hidden" style={{ width: logical.w, height: logical.h, transform: `scale(${scale})` }}>
                <BookingPagePreview page={page} meetingTypes={meetingTypes} apiBase={apiBase} device={device} />
              </div>
            </div>
          </div>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Shows your unsaved changes. This is a picture of the page: nothing in it can be clicked.</p>
    </div>
  );
}
